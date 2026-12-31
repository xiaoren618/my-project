const { app, BrowserWindow, Menu, globalShortcut, shell } = require('electron');
const path = require('path');

let mainWin = null;

function createMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about', label: '关于墨韵听书' },
              { type: 'separator' },
              { role: 'hide', label: '隐藏墨韵听书' },
              { role: 'hideOthers', label: '隐藏其他' },
              { role: 'unhide', label: '全部显示' },
              { type: 'separator' },
              { role: 'quit', label: '退出墨韵听书' }
            ]
          }
        ]
      : []),
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' }
      ]
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'forceReload', label: '强制重新加载' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' }
      ]
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'close', label: '关闭窗口' }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function registerMediaShortcuts() {
  try {
    globalShortcut.register('MediaPlayPause', () => {
      mainWin?.webContents.executeJavaScript(
        "document.getElementById('btn-play-pause')?.click()"
      );
    });
    globalShortcut.register('MediaNextTrack', () => {
      mainWin?.webContents.executeJavaScript(
        "document.getElementById('btn-next-chapter')?.click()"
      );
    });
    globalShortcut.register('MediaPreviousTrack', () => {
      mainWin?.webContents.executeJavaScript(
        "document.getElementById('btn-prev-chapter')?.click()"
      );
    });
  } catch {
    // Ignore shortcut registration failures
  }
}

function createWindow() {
  mainWin = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 480,
    minHeight: 600,
    title: '墨韵听书 (MoYun Audio)',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });
  mainWin.loadFile(path.join(__dirname, 'index.html'));
  mainWin.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWin.on('closed', () => {
    mainWin = null;
  });
}

app.whenReady().then(() => {
  createMenu();
  createWindow();
  registerMediaShortcuts();
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
