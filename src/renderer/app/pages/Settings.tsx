import { useEffect, useState } from 'react';
import type { PermissionState, Settings } from '@shared/types';
import { Icon } from '../../components/Icon';
import { PageHeader, Row, Section, Segmented, Select, Toggle } from '../../components/controls';
import { acceleratorFromEvent, prettyAccelerator } from '../../lib/format';
import { useStore } from '../store';

const PERM_LABEL: Record<PermissionState, string> = {
  granted: 'Granted',
  denied: 'Denied',
  'not-determined': 'Not granted',
  'not-required': 'Not required',
  unknown: 'Not yet requested'
};

export function SettingsPage() {
  const { settings, info, updateSettings, refreshInfo } = useStore();
  const [recording, setRecording] = useState(false);
  const [shortcutMsg, setShortcutMsg] = useState<string | null>(null);
  const [integrationMsg, setIntegrationMsg] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const mac = window.orbit.platform === 'darwin';

  useEffect(() => {
    if (!recording) return;
    const onKey = async (e: KeyboardEvent) => {
      e.preventDefault();
      if (e.key === 'Escape') return setRecording(false);
      const acc = acceleratorFromEvent(e, window.orbit.platform);
      if (!acc) return;
      setRecording(false);
      const test = await window.orbit.testShortcut(acc);
      if (!test.ok) return setShortcutMsg(test.error ?? 'Shortcut unavailable');
      setShortcutMsg(null);
      await updateSettings({ shortcut: acc });
      void refreshInfo();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recording, updateSettings, refreshInfo]);

  useEffect(() => void refreshInfo(), [refreshInfo]);

  if (!settings) return null;
  const set = (patch: Partial<Settings>) => void updateSettings(patch);
  const accPerm = info?.permissions.accessibility ?? 'unknown';
  const autoPerm = info?.permissions.automation ?? 'unknown';

  return (
    <>
      <PageHeader title="Settings" subtitle="Saved to your user profile. Nothing is sent anywhere." />

      <Section title="Appearance">
        <Row title="Theme">
          <Segmented label="Theme" value={settings.theme} onChange={(v) => set({ theme: v })} options={[{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
        </Row>
        <Row title="Reduce animations" description="Follows the system accessibility setting by default.">
          <Segmented label="Reduce animations" value={settings.reducedMotion} onChange={(v) => set({ reducedMotion: v })} options={[{ value: 'system', label: 'System' }, { value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]} />
        </Row>
      </Section>

      <Section title="Activation" footer={shortcutMsg ? <span className="text-danger">{shortcutMsg}</span> : info && !info.shortcut.registered ? <span className="text-warn">{info.shortcut.error}</span> : undefined}>
        <Row title="Global shortcut" description={`Opens the ring for the files selected in ${mac ? 'Finder' : 'File Explorer'}. Falls back to a file picker.`}>
          <button className={`btn-secondary min-w-[150px] font-mono ${recording ? 'ring-2 ring-accent' : ''}`} onClick={() => setRecording(true)} aria-label="Record a new shortcut">
            {recording ? 'Press keys…' : prettyAccelerator(settings.shortcut, window.orbit.platform)}
          </button>
        </Row>
        <Row
          title={`${mac ? 'Option' : 'Ctrl'}-drag gesture`}
          description={
            mac
              ? 'Hold the modifier while dragging files: the ring appears and you drop onto an action. Needs Accessibility permission.'
              : 'Hold the modifier while dragging files: the ring appears and you drop onto an action.'
          }
        >
          <Select
            label="Gesture modifier"
            value={settings.dragGesture.modifier}
            onChange={(v) => set({ dragGesture: { ...settings.dragGesture, modifier: v } })}
            options={(mac
              ? [{ value: 'alt', label: '⌥ Option' }, { value: 'ctrl', label: '⌃ Control' }, { value: 'meta', label: '⌘ Command' }, { value: 'shift', label: '⇧ Shift' }]
              : [{ value: 'ctrl', label: 'Ctrl' }, { value: 'alt', label: 'Alt' }, { value: 'shift', label: 'Shift' }]) as { value: Settings['dragGesture']['modifier']; label: string }[]}
          />
          <Toggle label="Enable drag gesture" checked={settings.dragGesture.enabled} onChange={(v) => set({ dragGesture: { ...settings.dragGesture, enabled: v } })} />
        </Row>
        {mac && (
          <Row title="Accessibility permission" description="Only needed for the Option-drag gesture. Everything else works without it.">
            <span className={`chip ${accPerm === 'granted' ? 'text-success' : ''}`}>{PERM_LABEL[accPerm]}</span>
            {accPerm !== 'granted' && (
              <button className="btn-secondary" onClick={async () => { await window.orbit.requestPermission('accessibility'); void refreshInfo(); }}>Request…</button>
            )}
            <button className="btn-ghost" onClick={() => void window.orbit.openPermissionSettings('accessibility')}>Open System Settings</button>
          </Row>
        )}
        <Row title="Floating drop target" description="A small always-on-top circle you can drop files onto.">
          <Toggle label="Floating drop target" checked={settings.showDropTarget} onChange={(v) => set({ showDropTarget: v })} />
        </Row>
      </Section>

      <Section title={mac ? 'Finder integration' : 'File Explorer integration'} footer={integrationMsg ?? undefined}>
        <Row
          title={info?.capabilities.contextMenuLabel ?? 'Context menu'}
          description={mac ? 'Adds “Convert with Orbit” to Finder → Quick Actions (Services) for any selection of files.' : 'Adds “Convert with Orbit” to the right-click menu (Windows 11: under “Show more options”) and to Send To. Per-user, no admin needed.'}
        >
          {info?.integrations.contextMenuInstalled ? (
            <>
              <span className="chip text-success"><Icon name="check" size={12} /> Installed</span>
              <button className="btn-secondary" onClick={async () => { setIntegrationMsg((await window.orbit.uninstallIntegration()).message); void refreshInfo(); }}>Remove</button>
            </>
          ) : (
            <button className="btn-primary" onClick={async () => { setIntegrationMsg((await window.orbit.installIntegration()).message); void refreshInfo(); }}>Install</button>
          )}
        </Row>
        {mac && (
          <Row title="Finder automation permission" description="Lets Orbit read which files are selected in Finder when you press the shortcut. macOS asks once.">
            <span className={`chip ${autoPerm === 'granted' ? 'text-success' : ''}`}>{PERM_LABEL[autoPerm]}</span>
            {autoPerm !== 'granted' && <button className="btn-secondary" onClick={async () => { await window.orbit.requestPermission('automation'); void refreshInfo(); }}>Request…</button>}
            <button className="btn-ghost" onClick={() => void window.orbit.openPermissionSettings('automation')}>Open System Settings</button>
          </Row>
        )}
      </Section>

      <Section title="Output">
        <Row title="Default output folder" description={settings.outputDir ?? 'Next to the original file (falls back to Documents/Orbit Converted if that folder is read-only).'}>
          {settings.outputDir && <button className="btn-ghost" onClick={() => set({ outputDir: null })}>Use original folder</button>}
          <button className="btn-secondary" onClick={async () => { const p = await window.orbit.pickFolder(); if (p) set({ outputDir: p }); }}>Choose…</button>
        </Row>
        <Row title="Preserve metadata" description="Keep EXIF (camera, date, GPS) and other metadata when converting images. Off by default for privacy.">
          <Toggle label="Preserve metadata" checked={settings.preserveMetadata} onChange={(v) => set({ preserveMetadata: v })} />
        </Row>
        <Row title="Paper size" description="Used for documents and images converted to PDF.">
          <Segmented label="Paper size" value={settings.paperSize} onChange={(v) => set({ paperSize: v })} options={[{ value: 'A4', label: 'A4' }, { value: 'Letter', label: 'Letter' }]} />
        </Row>
        <Row title="PDF → image resolution">
          <Select label="PDF resolution" value={settings.pdfDpi} onChange={(v) => set({ pdfDpi: v })} options={[72, 96, 150, 200, 300, 600].map((d) => ({ value: d, label: `${d} DPI` }))} />
        </Row>
      </Section>

      <Section title="Quality">
        <Row title="Image quality" description="JPG / WEBP / AVIF quality for conversions (compression uses its own presets).">
          <input type="range" min={40} max={100} value={settings.imageQuality} onChange={(e) => set({ imageQuality: Number(e.target.value) })} aria-label="Image quality" className="w-40 accent-[var(--accent)]" />
          <span className="w-8 text-right tabular-nums text-muted">{settings.imageQuality}</span>
        </Row>
        <Row title="Video quality" description="High ≈ CRF 20, Balanced ≈ CRF 23, Small ≈ CRF 27.">
          <Segmented label="Video quality" value={settings.videoQuality} onChange={(v) => set({ videoQuality: v })} options={[{ value: 'high', label: 'High' }, { value: 'balanced', label: 'Balanced' }, { value: 'small', label: 'Small' }]} />
        </Row>
        <Row
          title="Hardware acceleration"
          description={
            info?.ffmpeg.hwEncoders.length
              ? `Usable on this machine: ${info.ffmpeg.hwEncoders.join(', ')}. Falls back to software automatically.`
              : mac ? 'Uses VideoToolbox when available; falls back to software.' : 'Uses NVENC, Quick Sync or AMF when a working encoder is detected; falls back to software.'
          }
        >
          <Toggle label="Hardware acceleration" checked={settings.hardwareAcceleration} onChange={(v) => set({ hardwareAcceleration: v })} />
        </Row>
        <Row title="Quality-first software encoding" description="Always use the x264 software encoder for the best quality per byte (slower).">
          <Toggle label="Quality-first software encoding" checked={settings.qualityFirstSoftware} onChange={(v) => set({ qualityFirstSoftware: v })} />
        </Row>
        <Row title="Crop mode" description="Smart crop keeps the most interesting region of images. Videos use center crop.">
          <Segmented label="Crop mode" value={settings.cropMode} onChange={(v) => set({ cropMode: v })} options={[{ value: 'smart', label: 'Smart' }, { value: 'center', label: 'Center' }]} />
        </Row>
        <Row title="Fit background">
          <Select
            label="Fit background"
            value={settings.fitBackground}
            onChange={(v) => set({ fitBackground: v })}
            options={[{ value: 'blur', label: 'Blurred' }, { value: 'black', label: 'Black' }, { value: 'white', label: 'White' }, { value: 'transparent', label: 'Transparent' }, { value: 'custom', label: 'Custom colour' }]}
          />
          {settings.fitBackground === 'custom' && <input type="color" aria-label="Fit colour" value={settings.fitColor} onChange={(e) => set({ fitColor: e.target.value })} className="h-[30px] w-10 rounded-md border border-border" />}
        </Row>
      </Section>

      <Section title="System">
        <Row title="Maximum concurrent jobs">
          <Select label="Maximum concurrent jobs" value={settings.maxConcurrentJobs} onChange={(v) => set({ maxConcurrentJobs: v })} options={[1, 2, 3, 4, 6, 8].map((n) => ({ value: n, label: String(n) }))} />
        </Row>
        <Row title={mac ? 'Launch at login' : 'Start with Windows'}>
          <Toggle label="Start at login" checked={settings.startAtLogin} onChange={(v) => set({ startAtLogin: v })} />
        </Row>
        <Row title={mac ? 'Hide Dock icon in the background' : 'Keep running in the tray'} description={mac ? 'Orbit stays in the menu bar; the Dock icon appears only while a window is open.' : 'Closing the window keeps Orbit available from the system tray.'}>
          <Toggle label="Background mode" checked={settings.backgroundMode} onChange={(v) => set({ backgroundMode: v })} />
        </Row>
        <Row title="Notifications" description="Progress cards for conversions, and system notifications for watch-folder results.">
          <Toggle label="Notifications" checked={settings.notifications} onChange={(v) => set({ notifications: v })} />
        </Row>
        <Row title="Keep history for">
          <Select label="History retention" value={settings.historyRetentionDays} onChange={(v) => set({ historyRetentionDays: v })} options={[{ value: 7, label: '7 days' }, { value: 30, label: '30 days' }, { value: 90, label: '90 days' }, { value: 365, label: '1 year' }, { value: 0, label: 'Forever' }]} />
        </Row>
      </Section>

      <div className="flex items-center justify-end gap-2">
        {confirmReset ? (
          <>
            <span className="text-[12px] text-muted">Reset all settings to defaults? Watch folders are kept.</span>
            <button className="btn-secondary" onClick={() => setConfirmReset(false)}>Cancel</button>
            <button className="btn-danger" onClick={async () => { await window.orbit.resetSettings(); setConfirmReset(false); }}>Reset</button>
          </>
        ) : (
          <button className="btn-secondary" onClick={() => setConfirmReset(true)}>Reset settings…</button>
        )}
      </div>
    </>
  );
}
