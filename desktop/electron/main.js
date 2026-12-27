const { app, BrowserWindow, Menu, shell, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

// Keep a single running instance so two windows never contend on the SQLite DB.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let serverHandle = null;
let serverOrigin = '';
let isQuitting = false;

/** Ensure writable userData directory and seed .env from .env.example once. */
function prepareUserDataDir() {
  const userDataDir = app.getPath('userData');
  const dataSubDir = path.join(userDataDir, 'data');
  fs.mkdirSync(dataSubDir, { recursive: true });

  const targetEnv = path.join(userDataDir, '.env');
  const exampleEnv = app.isPackaged
    ? path.join(process.resourcesPath, '.env.example')
    : path.join(__dirname, '..', '..', '.env.example');
  if (!fs.existsSync(targetEnv) && fs.existsSync(exampleEnv)) {
    try {
      fs.copyFileSync(exampleEnv, targetEnv);
    } catch (err) {
      console.warn('[electron] Could not seed .env:', err.message);
    }
  }

  // Must be set before requiring server.js / database.js / envWriter.js / promptTemplates.js
  process.env.EMR_DATA_DIR = userDataDir;
  return userDataDir;
}

function getWindowIcon() {
  const icoPath = path.join(__dirname, '..', 'build-resources', 'icon.ico');
  const pngPath = path.join(__dirname, '..', 'build-resources', 'icon.png');
  if (process.platform === 'win32' && fs.existsSync(icoPath)) return icoPath;
  if (fs.existsSync(pngPath)) return pngPath;
  return undefined;
}

function buildAppMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        {
          label: '打开数据目录（病历数据库 / 配置）',
          click: () => shell.openPath(app.getPath('userData')),
        },
        {
          label: '打印当前病历',
          accelerator: 'CmdOrCtrl+P',
          click: () => mainWindow?.webContents.print(),
        },
        { type: 'separator' },
        { label: '退出', role: 'quit' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '重新加载', role: 'reload' },
        { label: '强制重新加载', role: 'forceReload' },
        { label: '开发者工具', role: 'toggleDevTools' },
        { type: 'separator' },
        { label: '实际大小', role: 'resetZoom' },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { type: 'separator' },
        { label: '全屏', role: 'togglefullscreen' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '关于',
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: '关于 电子病历工作台',
              message: `电子病历工作台 v${app.getVersion()}`,
              detail: `数据目录：\n${app.getPath('userData')}\n\n提示：卸载或升级本软件不会删除上述目录中的病历数据。`,
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function attachWindowGuards(win) {
  // Keep same-origin pages (prompts / record-types / diseases) inside desktop windows;
  // open external http(s) links in the user's system browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (serverOrigin && url.startsWith(serverOrigin)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1200,
          height: 820,
          minWidth: 900,
          minHeight: 560,
          icon: getWindowIcon(),
          autoHideMenuBar: true,
          webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    if (/^https?:/i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (serverOrigin && !url.startsWith(serverOrigin) && /^https?:/i.test(url)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 640,
    title: '电子病历工作台 (EMR Local)',
    icon: getWindowIcon(),
    backgroundColor: '#f5f4f0',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  attachWindowGuards(mainWindow);
  mainWindow.loadURL(serverOrigin);

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function shutdownServer() {
  if (serverHandle?.server) {
    try {
      serverHandle.server.close();
    } catch { /* ignore */ }
    serverHandle = null;
  }
  try {
    const db = require('../../src/services/database');
    if (db && typeof db.close === 'function') db.close();
  } catch { /* ignore */ }
}

// ── IPC handlers ──
ipcMain.handle('get-app-version', () => app.getVersion());
ipcMain.handle('get-user-data-path', () => app.getPath('userData'));
ipcMain.handle('open-user-data-dir', () => shell.openPath(app.getPath('userData')));

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(async () => {
  try {
    prepareUserDataDir();
    const { startServer } = require('../../server');
    // Bind loopback only on an OS-assigned free port: zero firewall prompt, zero port 8000 conflict.
    serverHandle = await startServer({ port: 0, host: '127.0.0.1' });
    serverOrigin = `http://127.0.0.1:${serverHandle.port}`;
    buildAppMenu();
    createWindow();
  } catch (err) {
    console.error('[electron] Failed to start:', err);
    dialog.showErrorBox(
      '启动失败',
      `电子病历工作台启动时发生错误：\n${err.message || err}\n\n请检查数据目录权限或重试。`,
    );
    app.quit();
  }
});

app.on('before-quit', () => {
  if (!isQuitting) {
    isQuitting = true;
    shutdownServer();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0 && serverOrigin) {
    createWindow();
  }
});
