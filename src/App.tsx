import './App.css'
import { ChecklistCard } from './components/ChecklistCard.tsx'
import { INITIAL_CHECKLIST } from './utils/projectHealth.ts'

const COMMANDS = [
  { command: 'npm run dev', description: '启动本地热更新开发服务器' },
  { command: 'npm run build', description: '执行 TypeScript 检查与生产构建' },
  { command: 'npm test', description: '运行 Vitest 单元测试套件' },
  { command: 'npm run lint', description: '使用 Oxlint 检查代码质量' },
]

function App() {
  return (
    <div className="page-shell">
      <header className="page-header">
        <p className="repo-meta">xiaoren618 / my-project</p>
        <h1 className="page-title">React + TypeScript + Vite 脚手架已就绪</h1>
        <p className="page-lead">
          已集成类型检查、生产构建与 Vitest 单元测试，并配合每日上午 9:00（UTC+8）远程自动巡检，确保主分支随时处于可构建、可测试状态。
        </p>
      </header>

      <main>
        <ChecklistCard initialItems={INITIAL_CHECKLIST} />
      </main>

      <footer className="scripts-footer" aria-labelledby="scripts-heading">
        <h2 id="scripts-heading" className="scripts-heading">
          常用脚本命令
        </h2>
        <ul className="scripts-list">
          {COMMANDS.map((entry) => (
            <li key={entry.command} className="script-item">
              <code className="script-cmd">{entry.command}</code>
              <span className="script-desc">{entry.description}</span>
            </li>
          ))}
        </ul>
      </footer>
    </div>
  )
}

export default App
