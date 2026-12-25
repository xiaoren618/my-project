import { useState, type FormEvent } from 'react'
import {
  calculateProgress,
  createChecklistItem,
  filterChecklist,
  type ChecklistItem,
  type FilterMode,
} from '../utils/projectHealth.ts'

interface ChecklistCardProps {
  initialItems: ChecklistItem[]
}

const FILTER_OPTIONS: { mode: FilterMode; label: string }[] = [
  { mode: 'all', label: '全部' },
  { mode: 'pending', label: '待处理' },
  { mode: 'completed', label: '已完成' },
]

export function ChecklistCard({ initialItems }: ChecklistCardProps) {
  const [items, setItems] = useState<ChecklistItem[]>(initialItems)
  const [filter, setFilter] = useState<FilterMode>('all')
  const [draftTitle, setDraftTitle] = useState('')

  const progress = calculateProgress(items)
  const visibleItems = filterChecklist(items, filter)

  function handleToggle(id: string) {
    setItems((current) =>
      current.map((item) =>
        item.id === id ? { ...item, completed: !item.completed } : item,
      ),
    )
  }

  function handleAddTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const nextItem = createChecklistItem(draftTitle)
    if (!nextItem) {
      return
    }
    setItems((current) => [...current, nextItem])
    setDraftTitle('')
  }

  return (
    <section className="checklist-panel" aria-labelledby="checklist-heading">
      <div className="panel-header">
        <div>
          <h2 id="checklist-heading" className="panel-heading">
            项目启动清单
          </h2>
          <p className="panel-subtext">
            追踪开发配置进度，并在本地提交前确保构建与测试全部通过。
          </p>
        </div>
        <span className="progress-metric" data-testid="progress-summary">
          {progress.completed}/{progress.total} ({progress.percentage}%)
        </span>
      </div>

      <div
        className="progress-track"
        role="progressbar"
        aria-label="项目配置完成度"
        aria-valuenow={progress.percentage}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className="progress-fill"
          style={{ width: `${progress.percentage}%` }}
        />
      </div>

      <form className="task-form" onSubmit={handleAddTask}>
        <input
          id="new-task-input"
          type="text"
          className="task-input"
          value={draftTitle}
          onChange={(event) => setDraftTitle(event.target.value)}
          placeholder="新增一项待办任务（例如：接入 API 客户端）"
          aria-label="新增待办任务"
        />
        <button id="add-task-button" type="submit" className="btn-primary">
          添加任务
        </button>
      </form>

      <div className="filter-bar" role="group" aria-label="筛选任务状态">
        {FILTER_OPTIONS.map((option) => (
          <button
            key={option.mode}
            id={`filter-${option.mode}`}
            type="button"
            className="filter-button"
            aria-pressed={filter === option.mode}
            onClick={() => setFilter(option.mode)}
          >
            {option.label}
          </button>
        ))}
      </div>

      {visibleItems.length === 0 ? (
        <p className="empty-state">当前筛选条件下暂无任务。</p>
      ) : (
        <ul className="checklist">
          {visibleItems.map((item) => (
            <li key={item.id} className="checklist-item">
              <label className="checklist-label">
                <input
                  id={`checkbox-${item.id}`}
                  type="checkbox"
                  className="checklist-checkbox"
                  checked={item.completed}
                  onChange={() => handleToggle(item.id)}
                />
                <span className={item.completed ? 'checklist-text-done' : ''}>
                  {item.title}
                </span>
              </label>
              <span className="item-tag">{item.category}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
