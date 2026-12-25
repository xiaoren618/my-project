export interface ChecklistItem {
  id: string
  title: string
  category: string
  completed: boolean
}

export type FilterMode = 'all' | 'pending' | 'completed'

export interface ProgressSummary {
  completed: number
  total: number
  percentage: number
}

export const INITIAL_CHECKLIST: ChecklistItem[] = [
  {
    id: 'init-stack',
    title: '初始化 React + TypeScript + Vite 开发脚手架',
    category: 'setup',
    completed: true,
  },
  {
    id: 'unit-tests',
    title: '配置 Vitest 与 Testing Library 单元测试',
    category: 'test',
    completed: true,
  },
  {
    id: 'daily-check',
    title: '启用每天 09:00（UTC+8）自动拉取与构建巡检',
    category: 'automation',
    completed: true,
  },
  {
    id: 'first-feature',
    title: '添加第一个业务功能模块与对应测试用例',
    category: 'feature',
    completed: false,
  },
]

export function calculateProgress(items: ChecklistItem[]): ProgressSummary {
  const total = items.length
  if (total === 0) {
    return { completed: 0, total: 0, percentage: 0 }
  }

  const completed = items.filter((item) => item.completed).length
  const percentage = Math.round((completed / total) * 100)
  return { completed, total, percentage }
}

export function filterChecklist(
  items: ChecklistItem[],
  mode: FilterMode,
): ChecklistItem[] {
  if (mode === 'pending') {
    return items.filter((item) => !item.completed)
  }
  if (mode === 'completed') {
    return items.filter((item) => item.completed)
  }
  return items
}

export function createChecklistItem(rawTitle: string): ChecklistItem | null {
  const title = rawTitle.trim()
  if (!title) {
    return null
  }

  return {
    id: `task-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title,
    category: 'custom',
    completed: false,
  }
}
