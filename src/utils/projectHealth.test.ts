import { describe, expect, it } from 'vitest'
import {
  calculateProgress,
  createChecklistItem,
  filterChecklist,
  type ChecklistItem,
} from './projectHealth.ts'

const SAMPLE_ITEMS: ChecklistItem[] = [
  { id: '1', title: 'Setup Vite', category: 'setup', completed: true },
  { id: '2', title: 'Add tests', category: 'test', completed: false },
  { id: '3', title: 'Configure build', category: 'build', completed: true },
]

describe('projectHealth utilities', () => {
  it('calculates completion progress accurately', () => {
    expect(calculateProgress(SAMPLE_ITEMS)).toEqual({
      completed: 2,
      total: 3,
      percentage: 67,
    })
  })

  it('handles empty checklists safely', () => {
    expect(calculateProgress([])).toEqual({
      completed: 0,
      total: 0,
      percentage: 0,
    })
  })

  it('filters checklist items by status mode', () => {
    expect(filterChecklist(SAMPLE_ITEMS, 'all')).toHaveLength(3)
    expect(filterChecklist(SAMPLE_ITEMS, 'pending').map((i) => i.id)).toEqual([
      '2',
    ])
    expect(
      filterChecklist(SAMPLE_ITEMS, 'completed').map((i) => i.id),
    ).toEqual(['1', '3'])
  })

  it('creates a trimmed checklist item or returns null for blank input', () => {
    expect(createChecklistItem('   ')).toBeNull()

    const created = createChecklistItem('  Add API client  ')
    expect(created).not.toBeNull()
    expect(created?.title).toBe('Add API client')
    expect(created?.category).toBe('custom')
    expect(created?.completed).toBe(false)
  })
})
