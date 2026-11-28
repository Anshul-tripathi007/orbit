import { Menu, Tray, nativeImage, type MenuItemConstructorOptions } from 'electron';
import { basename } from 'node:path';
import { assetPath } from './paths';
import type { OrbitApp } from './app';

const isMac = process.platform === 'darwin';

export class TrayController {
  private tray: Tray | null = null;

  constructor(private app: OrbitApp) {}

  create(): void {
    const icon = isMac
      ? nativeImage.createFromPath(assetPath('icons', 'trayTemplate.png'))
      : nativeImage.createFromPath(assetPath('icons', 'tray.ico'));
    if (isMac) icon.setTemplateImage(true);
    this.tray = new Tray(icon);
    this.tray.setToolTip('Orbit');
    if (isMac) {
      // Dropping files on the menu-bar icon opens the ring.
      this.tray.on('drop-files', (_e, files: string[]) => void this.app.showRing(files));
    } else {
      this.tray.on('click', () => this.app.windows.showMain());
    }
    this.refresh();
  }

  refresh(): void {
    if (!this.tray) return;
    const s = this.app.settings.get();
    const recent = this.app.history
      .list()
      .filter((h) => h.status === 'done' && h.outputs.length)
      .slice(0, 6);
    const recentItems: MenuItemConstructorOptions[] = recent.length
      ? recent.map((h) => ({
          label: `${basename(h.outputs[0]!)}  —  ${h.actionLabel}`,
          click: () => void this.app.revealOutput(h.outputs[0]!)
        }))
      : [{ label: 'No conversions yet', enabled: false }];
    const watchLabel = s.pausedWatchFolders ? 'Resume watch folders' : 'Pause watch folders';
    const template: MenuItemConstructorOptions[] = [
      { label: 'Convert files…', click: () => void this.app.pickAndShowRing() },
      { label: 'Recent conversions', submenu: recentItems },
      { type: 'separator' },
      ...(isMac
        ? ([
            {
              label: 'Watch folders',
              submenu: [
                { label: watchLabel, enabled: s.watchFolders.length > 0, click: () => void this.app.updateSettings({ pausedWatchFolders: !s.pausedWatchFolders }) },
                { label: 'Manage…', click: () => this.app.windows.showMain('watch') }
              ]
            }
          ] as MenuItemConstructorOptions[])
        : ([
            { label: watchLabel, enabled: s.watchFolders.length > 0, click: () => void this.app.updateSettings({ pausedWatchFolders: !s.pausedWatchFolders }) }
          ] as MenuItemConstructorOptions[])),
      {
        label: s.showDropTarget ? 'Hide floating drop target' : 'Show floating drop target',
        click: () => void this.app.updateSettings({ showDropTarget: !s.showDropTarget })
      },
      { label: 'Settings…', click: () => this.app.windows.showMain('settings') },
      { label: 'Open Orbit', click: () => this.app.windows.showMain() },
      { type: 'separator' },
      { label: 'Quit Orbit', role: 'quit' }
    ];
    this.tray.setContextMenu(Menu.buildFromTemplate(template));
  }

  destroy(): void {
    this.tray?.destroy();
    this.tray = null;
  }
}
