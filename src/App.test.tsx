import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import App from './App.tsx'

afterEach(() => {
  cleanup()
})

describe('App', () => {
  it('renders the main heading and initial checklist progress', () => {
    render(<App />)

    expect(
      screen.getByRole('heading', {
        level: 1,
        name: /React \+ TypeScript \+ Vite/,
      }),
    ).toBeInTheDocument()
    expect(screen.getByTestId('progress-summary')).toHaveTextContent(
      '3/4 (75%)',
    )
  })

  it('updates progress when toggling a checklist item', async () => {
    const user = userEvent.setup()
    render(<App />)

    const pendingCheckbox = screen.getByLabelText(
      '添加第一个业务功能模块与对应测试用例',
    )
    expect(pendingCheckbox).not.toBeChecked()

    await user.click(pendingCheckbox)
    expect(pendingCheckbox).toBeChecked()
    expect(screen.getByTestId('progress-summary')).toHaveTextContent(
      '4/4 (100%)',
    )
  })

  it('allows adding a new task and filtering by pending status', async () => {
    const user = userEvent.setup()
    render(<App />)

    const input = screen.getByLabelText('新增待办任务')
    await user.type(input, '集成接口健康检查')
    await user.click(screen.getByRole('button', { name: '添加任务' }))

    expect(screen.getByText('集成接口健康检查')).toBeInTheDocument()
    expect(screen.getByTestId('progress-summary')).toHaveTextContent(
      '3/5 (60%)',
    )

    await user.click(screen.getByRole('button', { name: '待处理' }))
    expect(screen.getByText('集成接口健康检查')).toBeInTheDocument()
    expect(
      screen.queryByText('初始化 React + TypeScript + Vite 开发脚手架'),
    ).not.toBeInTheDocument()
  })
})
