'use strict';
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'evidence');
app.disableHardwareAcceleration();
app.setPath('userData', path.join(os.tmpdir(), 'cxf-panel-capture'));
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  let win;
  try {
    win = new BrowserWindow({
      width: 1100,
      height: 900,
      useContentSize: true,
      show: false,
      backgroundColor: '#0b0d10',
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        paintWhenInitiallyHidden: true,
      },
    });
    win.webContents.on('console-message', (_e, level, message) => console.log('[panel console]', level, message));
    win.setBounds({ x: -4000, y: -4000, width: 1100, height: 900 });
    await win.loadFile(path.join(ROOT, 'src', 'panel', 'panel.html'));
    win.showInactive();
    await wait(2000);
    let img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(OUT, 'ui-panel.png'), img.toPNG());
    console.log('saved ui-panel.png', img.getSize().width + 'x' + img.getSize().height, img.toPNG().length);
    win.setContentSize(560, 900);
    await wait(900);
    img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(OUT, 'ui-panel-narrow.png'), img.toPNG());
    console.log('saved ui-panel-narrow.png', img.getSize().width + 'x' + img.getSize().height, img.toPNG().length);
    app.exit(0);
  } catch (error) {
    console.error('panel capture failed:', error && error.stack ? error.stack : error);
    app.exit(1);
  }
});
