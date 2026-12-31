import importlib.util
import pathlib
import sys
import types
import unittest
from unittest.mock import patch, Mock

ROOT = pathlib.Path(__file__).resolve().parents[1]


def _load_with_stubs():
    """以隔离方式加载 bilibili_collection：stub 掉它依赖的 app 包模块，
    避免污染 sys.modules 影响其它使用 stub 的测试（如 test_ydl_retry_opts）。"""
    stub_specs = {
        "app": {},
        "app.services": {},
        "app.utils": {},
        "app.services.cookie_manager": {
            "CookieConfigManager": lambda: types.SimpleNamespace(get=lambda p: "SESSDATA=fake")
        },
        "app.utils.logger": {"get_logger": lambda name: types.SimpleNamespace(
            warning=lambda *a, **k: None, exception=lambda *a, **k: None, info=lambda *a, **k: None
        )},
        "app.utils.url_parser": {
            "extract_bilibili_p_number": lambda u: None,
            "extract_video_id": lambda u, p: _extract_bvid(u),
            "resolve_bilibili_short_url": lambda u: None,
        },
    }
    created = []
    for name, attrs in stub_specs.items():
        if name in sys.modules:
            continue
        module = types.ModuleType(name)
        for key, value in attrs.items():
            setattr(module, key, value)
        sys.modules[name] = module
        created.append(name)

    try:
        spec = importlib.util.spec_from_file_location(
            "bilibili_collection_test_target",
            ROOT / "app" / "services" / "bilibili_collection.py",
        )
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    finally:
        for name in created:
            sys.modules.pop(name, None)


def _extract_bvid(url):
    import re
    m = re.search(r"BV([0-9A-Za-z]+)", url)
    return f"BV{m.group(1)}" if m else None


bc = _load_with_stubs()


def _resp(payload):
    resp = Mock()
    resp.json.return_value = payload
    return resp


class TestBilibiliCollection(unittest.TestCase):
    def _fetcher(self):
        return bc.BilibiliCollectionFetcher()

    def test_ugc_season_pagination_and_dedupe(self):
        view = {
            "code": 0,
            "data": {
                "bvid": "BV1base000001",
                "title": "示例视频",
                "pic": "http://img/cover.jpg",
                "owner": {"mid": 1001},
                "pages": [{"page": 1, "part": "P1"}],
                "ugc_season": {"id": 555, "mid": 1001, "title": "示例合集", "cover": "http://img/season.jpg"},
            },
        }
        page1 = {
            "code": 0,
            "data": {
                "archives": [
                    {"bvid": "BV1episode0001", "cid": 111, "page": 1, "title": "第一集", "pic": "http://img/1.jpg", "duration": 100},
                    {"bvid": "BV1episode0002", "cid": 222, "page": 1, "title": "第二集", "pic": "http://img/2.jpg", "duration": 200},
                ],
                "page": {"total": 3},
            },
        }
        page2 = {
            "code": 0,
            "data": {
                "archives": [
                    {"bvid": "BV1episode0002", "cid": 222, "page": 1, "title": "第二集", "pic": "http://img/2.jpg", "duration": 200},
                    {"bvid": "BV1episode0003", "cid": 333, "page": 1, "title": "第三集", "pic": "http://img/3.jpg", "duration": 300},
                ],
                "page": {"total": 3},
            },
        }
        with patch.object(bc.requests, "get", side_effect=[_resp(view), _resp(page1), _resp(page2)]) as mock_get:
            result = self._fetcher().fetch("https://www.bilibili.com/video/BV1base000001")

        self.assertEqual(result.source_type, "ugc_season")
        self.assertEqual(result.source_id, "555")
        self.assertEqual(result.title, "示例合集")
        self.assertFalse(result.truncated)
        self.assertEqual(len(result.items), 3)
        self.assertEqual(len({i.key for i in result.items}), 3)
        self.assertEqual(result.items[0].url, "https://www.bilibili.com/video/BV1episode0001?p=1")
        self.assertEqual(mock_get.call_count, 3)

    def test_pages_fallback(self):
        view = {
            "code": 0,
            "data": {
                "bvid": "BV1multipage0001",
                "title": "多 P 视频",
                "pic": "http://img/cover.jpg",
                "owner": {"mid": 1002},
                "pages": [
                    {"page": 1, "part": "上集", "cid": 11, "duration": 60},
                    {"page": 2, "part": "中集", "cid": 22, "duration": 70},
                    {"page": 3, "part": "下集", "cid": 33, "duration": 80},
                ],
            },
        }
        with patch.object(bc.requests, "get", return_value=_resp(view)):
            result = self._fetcher().fetch("https://www.bilibili.com/video/BV1multipage0001")

        self.assertEqual(result.source_type, "pages")
        self.assertEqual(len(result.items), 3)
        self.assertEqual([i.page for i in result.items], [1, 2, 3])
        self.assertEqual([i.title for i in result.items], ["上集", "中集", "下集"])
        self.assertEqual(result.items[2].url, "https://www.bilibili.com/video/BV1multipage0001?p=3")

    def test_season_api_risk_control_falls_back_to_embedded_episodes(self):
        view = {
            "code": 0,
            "data": {
                "bvid": "BV1base000002",
                "title": "示例",
                "owner": {"mid": 1003},
                "pages": [{"page": 1, "part": "P1"}],
                "ugc_season": {
                    "id": 777,
                    "mid": 1003,
                    "title": "内嵌合集",
                    "sections": [{
                        "episodes": [
                            {"bvid": "BV1emb0000001", "cid": 1, "page": 1, "title": "EP1", "duration": 10},
                            {"bvid": "BV1emb0000002", "cid": 2, "page": 1, "title": "EP2", "duration": 20},
                        ]
                    }],
                },
            },
        }
        risk = {"code": -352, "message": "-352 风控校验失败", "data": None}
        with patch.object(bc.requests, "get", side_effect=[_resp(view), _resp(risk)]):
            result = self._fetcher().fetch("https://www.bilibili.com/video/BV1base000002")

        self.assertEqual(result.source_type, "ugc_season")
        self.assertTrue(result.truncated)
        self.assertEqual(len(result.items), 2)
        self.assertEqual(result.items[0].url, "https://www.bilibili.com/video/BV1emb0000001?p=1")

    def test_b23_short_link_is_resolved(self):
        view = {
            "code": 0,
            "data": {
                "bvid": "BV1short000001",
                "title": "短链视频",
                "owner": {"mid": 1004},
                "pages": [{"page": 1, "part": "P1", "cid": 9, "duration": 30}],
            },
        }
        with patch.object(bc, "resolve_bilibili_short_url", return_value="https://www.bilibili.com/video/BV1short000001") as resolve_mock, \
             patch.object(bc.requests, "get", return_value=_resp(view)):
            result = self._fetcher().fetch("https://b23.tv/abc123")

        resolve_mock.assert_called_once_with("https://b23.tv/abc123")
        self.assertEqual(result.items[0].bvid, "BV1short000001")

    def test_non_bilibili_url_raises(self):
        with self.assertRaises(bc.CollectionError) as ctx:
            self._fetcher().fetch("https://www.youtube.com/watch?v=abcdefghijk")
        self.assertEqual(ctx.exception.code, 300101)

    def test_max_pages_sets_truncated(self):
        view = {
            "code": 0,
            "data": {
                "bvid": "BV1bigseason000",
                "title": "大合集",
                "owner": {"mid": 1005},
                "pages": [{"page": 1, "part": "P1"}],
                "ugc_season": {"id": 999, "mid": 1005, "title": "大合集"},
            },
        }
        def make_page(n):
            return {
                "code": 0,
                "data": {
                    "archives": [{"bvid": f"BV1item{n:04d}", "cid": n, "page": 1, "title": f"EP{n}", "duration": 10}],
                    "page": {"total": 1000},
                },
            }
        pages_resp = [_resp(make_page(i)) for i in range(1, bc.MAX_PAGES + 1)]
        with patch.object(bc.requests, "get", side_effect=[_resp(view)] + pages_resp):
            result = self._fetcher().fetch("https://www.bilibili.com/video/BV1bigseason000")

        self.assertTrue(result.truncated)
        self.assertEqual(len(result.items), bc.MAX_PAGES)

    def test_empty_url_raises(self):
        with self.assertRaises(bc.CollectionError):
            self._fetcher().fetch("")


if __name__ == "__main__":
    unittest.main()
