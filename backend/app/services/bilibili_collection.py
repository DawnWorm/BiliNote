"""根据一个 B 站视频链接，拉取其所属 UGC 合集（无则回退分 P 列表）。

用于批量转写场景：用户只需提供一个视频链接，即可勾选同合集内的多个视频。
"""

from dataclasses import dataclass, field
from typing import List, Optional
from urllib.parse import urlparse

import requests

from app.services.cookie_manager import CookieConfigManager
from app.utils.logger import get_logger
from app.utils.url_parser import (
    extract_bilibili_p_number,
    extract_video_id,
    resolve_bilibili_short_url,
)

logger = get_logger(__name__)

VIEW_API = "https://api.bilibili.com/x/web-interface/view"
SEASON_API = "https://api.bilibili.com/x/polymer/web-space/seasons_archives_list"
MAX_PAGES = 10
PAGE_SIZE = 30
UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
)


class CollectionError(Exception):
    def __init__(self, msg: str, code: int = 300103):
        super().__init__(msg)
        self.msg = msg
        self.code = code


@dataclass
class CollectionItem:
    key: str                  # f"{bvid}:{page}" 去重键
    bvid: str
    cid: Optional[int]
    page: Optional[int]       # 合集条目一般为 1；分 P 条目为真实页码
    title: str
    cover: str
    duration: int
    url: str                  # https://www.bilibili.com/video/<bvid>?p=N


@dataclass
class CollectionResult:
    source_type: str          # 'ugc_season' | 'pages'
    source_id: str
    title: str
    cover: str
    bvid: str
    mid: Optional[int]
    total: int
    truncated: bool
    items: List[CollectionItem] = field(default_factory=list)


class BilibiliCollectionFetcher:
    """拉取视频所属合集 / 分 P 列表。刻意不复用 normalize_video_url，
    因为那会把任意 B 站链接压成 /video/BVxxx，破坏原始链接语义。"""

    def __init__(self):
        self._cookie = CookieConfigManager().get("bilibili") or ""

    def _headers(self) -> dict:
        headers = {"User-Agent": UA, "Referer": "https://www.bilibili.com/"}
        if self._cookie:
            headers["Cookie"] = self._cookie
        return headers

    def _get_json(self, url: str, params: dict) -> dict:
        try:
            resp = requests.get(url, params=params, headers=self._headers(), timeout=10)
            data = resp.json()
        except Exception as e:
            raise CollectionError(f"请求 B 站接口失败: {e}", 300104)
        if data.get("code") != 0:
            raise CollectionError(
                f"B 站接口返回错误 {data.get('code')}: {data.get('message')}", 300104
            )
        return data.get("data") or {}

    def fetch(self, video_url: str) -> CollectionResult:
        if not video_url or not str(video_url).strip():
            raise CollectionError("请输入 B 站视频链接", 300101)

        url = str(video_url).strip()
        if "b23.tv" in url:
            resolved = resolve_bilibili_short_url(url)
            if resolved:
                url = resolved
        else:
            host = (urlparse(url).hostname or "").lower()
            if host and not (host == "bilibili.com" or host.endswith(".bilibili.com")):
                raise CollectionError("仅支持 B 站视频链接", 300101)

        bvid = extract_video_id(url, "bilibili")
        if not bvid:
            raise CollectionError("无法从链接解析 BV 号，请检查链接是否正确", 300103)

        p = extract_bilibili_p_number(url)
        params = {"bvid": bvid}
        if p:
            params["p"] = p
        view = self._get_json(VIEW_API, params)

        ugc = view.get("ugc_season")
        if ugc and ugc.get("id"):
            try:
                return self._from_ugc_season(view, ugc, bvid)
            except CollectionError as e:
                logger.warning(f"seasons_archives_list 拉取失败，回退内嵌 episodes: {e}")
                return self._from_embedded_episodes(view, ugc, bvid)
        return self._from_pages(view, bvid)

    def _from_ugc_season(self, view: dict, ugc: dict, bvid: str) -> CollectionResult:
        mid = ugc.get("mid") or (view.get("owner") or {}).get("mid")
        sid = ugc.get("id")
        items: List[CollectionItem] = []
        total = 0
        truncated = False
        for page_idx in range(1, MAX_PAGES + 1):
            data = self._get_json(SEASON_API, {
                "mid": mid,
                "season_id": sid,
                "page_num": page_idx,
                "page_size": PAGE_SIZE,
            })
            archives = data.get("archives") or []
            page_info = data.get("page") or {}
            total = page_info.get("total") or total or len(archives)
            for archive in archives:
                item = self._item_from_archive(archive)
                if item:
                    items.append(item)
            if not archives or len(items) >= total:
                break
            if page_idx == MAX_PAGES:
                truncated = True
        if not items:
            raise CollectionError("该合集暂无可转写的视频", 300105)
        return CollectionResult(
            source_type="ugc_season",
            source_id=str(sid),
            title=ugc.get("title") or "",
            cover=ugc.get("cover") or "",
            bvid=bvid,
            mid=mid,
            total=total or len(items),
            truncated=truncated,
            items=self._dedupe(items),
        )

    def _from_embedded_episodes(self, view: dict, ugc: dict, bvid: str) -> CollectionResult:
        items: List[CollectionItem] = []
        for section in ugc.get("sections") or []:
            for episode in section.get("episodes") or []:
                item = self._item_from_archive(episode)
                if item:
                    items.append(item)
        if not items:
            raise CollectionError("该合集暂无可转写的视频", 300105)
        return CollectionResult(
            source_type="ugc_season",
            source_id=str(ugc.get("id") or ""),
            title=ugc.get("title") or "",
            cover=ugc.get("cover") or "",
            bvid=bvid,
            mid=ugc.get("mid") or (view.get("owner") or {}).get("mid"),
            total=len(items),
            truncated=True,
            items=self._dedupe(items),
        )

    def _from_pages(self, view: dict, bvid: str) -> CollectionResult:
        pages = view.get("pages") or []
        if not pages:
            raise CollectionError("未找到合集或分 P 列表", 300105)
        items: List[CollectionItem] = []
        for page in pages:
            n = page.get("page") or 1
            items.append(CollectionItem(
                key=f"{bvid}:{n}",
                bvid=bvid,
                cid=page.get("cid"),
                page=n,
                title=page.get("part") or view.get("title") or bvid,
                cover=view.get("pic") or "",
                duration=int(page.get("duration") or 0),
                url=f"https://www.bilibili.com/video/{bvid}?p={n}",
            ))
        return CollectionResult(
            source_type="pages",
            source_id=bvid,
            title=view.get("title") or "",
            cover=view.get("pic") or "",
            bvid=bvid,
            mid=(view.get("owner") or {}).get("mid"),
            total=len(items),
            truncated=False,
            items=items,
        )

    @staticmethod
    def _item_from_archive(archive: dict) -> Optional[CollectionItem]:
        bvid = archive.get("bvid")
        if not bvid:
            return None
        page = archive.get("page") or 1
        return CollectionItem(
            key=f"{bvid}:{page}",
            bvid=bvid,
            cid=archive.get("cid"),
            page=page,
            title=archive.get("title") or bvid,
            cover=archive.get("pic") or "",
            duration=int(archive.get("duration") or 0),
            url=f"https://www.bilibili.com/video/{bvid}?p={page}",
        )

    @staticmethod
    def _dedupe(items: List[CollectionItem]) -> List[CollectionItem]:
        seen = set()
        result = []
        for item in items:
            if item.key not in seen:
                seen.add(item.key)
                result.append(item)
        return result
