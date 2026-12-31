import { Button, Popconfirm, Space, Table, Tag, type TableProps } from 'antd'
import { Eye, RotateCw, Trash2 } from 'lucide-react'
import MediaActionButtons from '@/components/notes/MediaActionButtons'
import type { TranscriptionRecord } from '@/types/library'
import { formatDateTime, sourceLabel, statusLabel } from '@/types/library'

interface HistoryTableProps {
  records: TranscriptionRecord[]
  total: number
  page: number
  pageSize: number
  loading: boolean
  onPageChange: (page: number, pageSize: number) => void
  onView: (record: TranscriptionRecord) => void
  onRetry: (record: TranscriptionRecord) => void
  onDelete: (record: TranscriptionRecord) => void
}

/** 转写历史表格：antd Table 内置分页 + 查看/重试/删除。 */
const HistoryTable = ({
  records,
  total,
  page,
  pageSize,
  loading,
  onPageChange,
  onView,
  onRetry,
  onDelete,
}: HistoryTableProps) => {
  const columns: TableProps<TranscriptionRecord>['columns'] = [
    {
      title: '标题',
      dataIndex: 'title',
      key: 'title',
      ellipsis: true,
      render: (_value, record) => (
        <span title={record.title ?? record.video_url ?? record.task_id}>
          {record.title || record.video_id || record.task_id}
        </span>
      ),
    },
    {
      title: '来源',
      dataIndex: 'source_type',
      key: 'source_type',
      width: 90,
      render: value => sourceLabel(String(value ?? '')),
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 110,
      render: value => (
        <Tag bordered={false} color={value === 'SUCCESS' ? 'green' : value === 'FAILED' ? 'red' : 'blue'}>
          {statusLabel(String(value ?? ''))}
        </Tag>
      ),
    },
    {
      title: '创建时间',
      dataIndex: 'created_at',
      key: 'created_at',
      width: 170,
      render: value => <span className="text-xs">{formatDateTime(String(value ?? ''))}</span>,
    },
    {
      title: '操作',
      key: 'actions',
      width: 220,
      render: (_value, record) => (
        <Space size={0}>
          <Button
            type="text"
            size="small"
            icon={<Eye className="h-3.5 w-3.5" />}
            title="查看"
            aria-label="查看"
            onClick={() => onView(record)}
          />
          <MediaActionButtons
            taskId={record.task_id}
            sourceType={record.source_type}
            videoUrl={record.video_url}
            localFilePath={record.local_file_path}
            compact
          />
          <Button
            type="text"
            size="small"
            icon={<RotateCw className="h-3.5 w-3.5" />}
            title="重试"
            aria-label="重试"
            onClick={() => onRetry(record)}
          />
          <Popconfirm title="确认删除该记录及关联笔记？" onConfirm={() => onDelete(record)}>
            <Button
              type="text"
              size="small"
              danger
              icon={<Trash2 className="h-3.5 w-3.5" />}
              title="删除"
              aria-label="删除"
            />
          </Popconfirm>
        </Space>
      ),
    },
  ]

  return (
    <Table<TranscriptionRecord>
      rowKey="task_id"
      columns={columns}
      dataSource={records}
      loading={loading}
      size="middle"
      pagination={{
        current: page,
        pageSize,
        total,
        showSizeChanger: false,
        showTotal: count => `共 ${count} 条`,
        onChange: onPageChange,
      }}
      scroll={{ x: 760 }}
    />
  )
}

export default HistoryTable
