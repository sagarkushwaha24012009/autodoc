import React, { useEffect, useState } from 'react';
import {
  Activity,
  Bell,
  BookOpen,
  Cpu,
  Film,
  FolderKanban,
  HelpCircle,
  Images,
  LayoutDashboard,
  Moon,
  PlusCircle,
  Settings,
  Sun,
  UploadCloud,
  X,
} from 'lucide-react';
import { useStudioStore, type NavTab } from '../store/useStudioStore';
import { Badge, Button, statusTone } from './ui';

const NAV_ITEMS: Array<{ id: NavTab; label: string; shortcut: string; icon: React.ReactNode }> = [
  { id: 'dashboard', label: 'Dashboard', shortcut: 'Ctrl+1', icon: <LayoutDashboard className="w-4 h-4" /> },
  { id: 'new_production', label: 'New Production', shortcut: 'Ctrl+2', icon: <PlusCircle className="w-4 h-4" /> },
  { id: 'projects', label: 'Projects', shortcut: 'Ctrl+3', icon: <FolderKanban className="w-4 h-4" /> },
  { id: 'production_queue', label: 'Production Queue', shortcut: 'Ctrl+4', icon: <Activity className="w-4 h-4" /> },
  { id: 'asset_library', label: 'Asset Library', shortcut: 'Ctrl+5', icon: <Images className="w-4 h-4" /> },
  { id: 'video_editor', label: 'Video Editor', shortcut: 'Ctrl+6', icon: <Film className="w-4 h-4" /> },
  { id: 'publishing', label: 'Publishing', shortcut: 'Ctrl+7', icon: <UploadCloud className="w-4 h-4" /> },
  { id: 'ai_models', label: 'AI Models', shortcut: 'Ctrl+8', icon: <Cpu className="w-4 h-4" /> },
  { id: 'prompt_library', label: 'Prompt Library', shortcut: 'Ctrl+9', icon: <BookOpen className="w-4 h-4" /> },
  { id: 'settings', label: 'Settings', shortcut: 'Ctrl+0', icon: <Settings className="w-4 h-4" /> },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const {
    activeNav,
    setActiveNav,
    projects,
    currentProjectId,
    selectProject,
    notifications,
    liveProgress,
    renderProgress,
    lastRouteDecision,
    settings,
    refreshSettings,
    errorBanner,
    setErrorBanner,
  } = useStudioStore();

  const [sidebarWidth, setSidebarWidth] = useState(232);
  const [dragging, setDragging] = useState(false);
  const [showNotifs, setShowNotifs] = useState(false);
  const [showHelp, setShowHelp] = useState(false);

  const currentProject = projects.find((p) => p.id === currentProjectId) ?? null;
  const unreadCount = notifications.filter((n) => !n.read).length;
  const activeJobs = projects.filter((p) => p.status === 'running' || p.status === 'queued');
  const activeProg = currentProjectId ? liveProgress[currentProjectId] : undefined;
  const activeRender = currentProjectId ? renderProgress[currentProjectId] : undefined;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.shiftKey && !e.altKey) {
        const idx = e.key === '0' ? 9 : Number(e.key) - 1;
        if (idx >= 0 && idx < NAV_ITEMS.length) {
          e.preventDefault();
          setActiveNav(NAV_ITEMS[idx].id);
        } else if (e.key.toLowerCase() === 'n') {
          e.preventDefault();
          setActiveNav('new_production');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setActiveNav]);

  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: MouseEvent) => {
      setSidebarWidth(Math.max(190, Math.min(310, e.clientX)));
    };
    const onUp = () => setDragging(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [dragging]);

  const toggleTheme = async () => {
    if (!settings) return;
    const next = settings.appearance.theme === 'dark' ? 'light' : 'dark';
    await window.autoDoc.settings.update({
      appearance: { ...settings.appearance, theme: next },
    });
    await refreshSettings();
  };

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[var(--bg-base)]">
      {/* Top Global Header */}
      <header className="h-12 shrink-0 border-b studio-border bg-[var(--bg-panel)] px-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-cyan-500 flex items-center justify-center text-slate-950 font-black text-xs tracking-tighter">
              AD
            </div>
            <div className="leading-none">
              <span className="text-sm font-semibold tracking-tight studio-text-primary">
                AutoDoc Studio
              </span>
              <span className="ml-2 text-[10px] font-medium px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] studio-text-muted border studio-border">
                v1.0
              </span>
            </div>
          </div>

          <div className="h-5 w-px bg-[var(--border-subtle)] mx-1" />

          {/* Current Project Switcher */}
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[11px] studio-text-muted shrink-0">Project:</span>
            <select
              aria-label="Current Project"
              value={currentProjectId ?? ''}
              onChange={(e) => void selectProject(e.target.value || null)}
              className="text-xs font-medium px-2.5 py-1 rounded-md studio-elevated studio-text-primary max-w-[260px] truncate focus:outline-none focus:ring-1 focus:ring-cyan-500"
            >
              {projects.length === 0 && <option value="">No project selected</option>}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            {currentProject && (
              <Badge tone={statusTone(currentProject.status)}>
                {currentProject.status.replace('_', ' ')} · {currentProject.overallProgress}%
              </Badge>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* Subtle Smart Router Indicator */}
          {lastRouteDecision && (
            <button
              onClick={() => setActiveNav('ai_models')}
              title={lastRouteDecision.reason}
              className="hidden xl:flex items-center gap-1.5 px-2.5 py-1 rounded-md studio-elevated border studio-border text-[11px] studio-text-secondary hover:studio-text-primary cursor-pointer"
            >
              <Cpu className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
              <span className="max-w-[230px] truncate">
                {lastRouteDecision.modelDisplayName} · {lastRouteDecision.taskLabel}
              </span>
            </button>
          )}

          {/* Background Task Indicator */}
          {(activeJobs.length > 0 || (activeRender && activeRender.percent < 100)) && (
            <button
              onClick={() => setActiveNav('production_queue')}
              className="flex items-center gap-2 px-2.5 py-1 rounded-md bg-cyan-500/10 border border-cyan-500/30 text-cyan-300 text-xs hover:bg-cyan-500/20 cursor-pointer"
              title="View running production tasks"
            >
              <span className="w-2 h-2 rounded-full bg-cyan-400 animate-pulse" />
              <span className="max-w-[220px] truncate">
                {activeRender && activeRender.percent < 100
                  ? `Rendering ${activeRender.percent}%`
                  : activeProg?.message || `${activeJobs.length} active production`}
              </span>
            </button>
          )}

          {/* Theme Toggle */}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void toggleTheme()}
            title="Toggle Dark / Light Theme"
          >
            {settings?.appearance.theme === 'light' ? (
              <Moon className="w-4 h-4" />
            ) : (
              <Sun className="w-4 h-4" />
            )}
          </Button>

          {/* Notifications */}
          <div className="relative">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowNotifs((v) => !v)}
              title="Notifications"
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-cyan-500 text-slate-950 text-[10px] font-bold">
                  {unreadCount}
                </span>
              )}
            </Button>

            {showNotifs && (
              <div className="absolute right-0 mt-2 w-80 studio-surface rounded-xl shadow-2xl z-40 p-3 space-y-2 max-h-96 overflow-y-auto">
                <div className="flex items-center justify-between pb-1 border-b studio-border">
                  <span className="text-xs font-semibold studio-text-primary">Notifications</span>
                  <button
                    onClick={() => setShowNotifs(false)}
                    className="studio-text-muted hover:studio-text-primary cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                {notifications.length === 0 ? (
                  <p className="text-xs studio-text-muted py-4 text-center">No notifications yet.</p>
                ) : (
                  notifications.map((n) => (
                    <div
                      key={n.id}
                      onClick={async () => {
                        await window.autoDoc.app.markNotificationRead(n.id);
                        if (n.projectId) {
                          await selectProject(n.projectId);
                          setActiveNav('production_queue');
                        }
                        setShowNotifs(false);
                      }}
                      className={`p-2 rounded-lg studio-elevated text-xs space-y-0.5 cursor-pointer hover:bg-[var(--bg-hover)] ${
                        n.read ? 'opacity-65' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold studio-text-primary">{n.title}</span>
                        <Badge tone={statusTone(n.level === 'warning' ? 'warning' : n.level === 'error' ? 'failed' : n.level === 'success' ? 'completed' : 'info')}>
                          {n.level}
                        </Badge>
                      </div>
                      <p className="studio-text-secondary">{n.message}</p>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          <Button variant="ghost" size="sm" onClick={() => setActiveNav('settings')} title="Settings">
            <Settings className="w-4 h-4" />
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setShowHelp(true)} title="Help & Shortcuts">
            <HelpCircle className="w-4 h-4" />
          </Button>
        </div>
      </header>

      {errorBanner && (
        <div className="bg-rose-500/15 border-b border-rose-500/30 px-4 py-2 text-xs text-rose-300 flex items-center justify-between">
          <span>{errorBanner}</span>
          <button onClick={() => setErrorBanner(null)} className="hover:text-white cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Workspace Body */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Resizable Sidebar */}
        <aside
          style={{ width: sidebarWidth }}
          className="shrink-0 bg-[var(--bg-panel)] border-r studio-border flex flex-col justify-between p-2.5 overflow-y-auto"
        >
          <nav className="space-y-1">
            {NAV_ITEMS.map((item) => {
              const active = activeNav === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setActiveNav(item.id)}
                  title={`${item.label} (${item.shortcut})`}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                      : 'studio-text-secondary hover:bg-[var(--bg-hover)] hover:studio-text-primary border border-transparent'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    {item.icon}
                    <span>{item.label}</span>
                  </span>
                  <span className="text-[10px] studio-text-muted opacity-70">{item.shortcut.replace('Ctrl+', '⌘')}</span>
                </button>
              );
            })}
          </nav>

          <div className="pt-3 mt-3 border-t studio-border px-2 space-y-1.5 text-[11px] studio-text-muted">
            <div className="flex items-center justify-between">
              <span>Cost Policy</span>
              <span className="font-medium text-emerald-400">
                {settings?.aiProviders.allowPaidFallback ? 'Paid Allowed' : 'Free-First'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>Default Voice</span>
              <span className="font-medium studio-text-secondary">
                {settings?.voice.defaultVoice ?? 'Enzo'}
              </span>
            </div>
          </div>
        </aside>

        {/* Resize Handle */}
        <div
          onMouseDown={() => setDragging(true)}
          className="w-1 cursor-col-resize hover:bg-cyan-500/40 transition-colors shrink-0"
          title="Drag to resize sidebar"
        />

        {/* Main Screen Content */}
        <main className="flex-1 min-w-0 overflow-y-auto p-5">{children}</main>
      </div>

      {/* Help Modal */}
      {showHelp && (
        <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4">
          <div className="studio-surface rounded-xl max-w-lg w-full p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold studio-text-primary">AutoDoc Studio Quick Guide</h3>
              <button onClick={() => setShowHelp(false)} className="studio-text-muted hover:studio-text-primary cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2.5 text-xs studio-text-secondary leading-relaxed">
              <p>
                <strong className="studio-text-primary">1. Configure API Key:</strong> Open{' '}
                <em>AI Models</em>, add your Google AI Studio / Gemini API key, and click <em>Test Connection</em>. Keys are encrypted via Windows DPAPI.
              </p>
              <p>
                <strong className="studio-text-primary">2. Start Full Production:</strong> Open{' '}
                <em>New Production</em>, enter one documentary idea, and click <em>Start Full Production</em>. AutoDoc Studio automatically executes all 30 stages (research, script, Enzo voiceover, audio transcription, character references, storyboard, 10-image batches, timeline, captions, audio mix, thumbnail, metadata, QC, and FFmpeg MP4 render).
              </p>
              <p>
                <strong className="studio-text-primary">3. Review & Publish:</strong> Inspect or adjust scenes, captions, and audio in <em>Video Editor</em>, render in Draft/Standard/High Quality, and explicitly approve YouTube publishing when ready.
              </p>
              <div className="pt-2 border-t studio-border grid grid-cols-2 gap-1.5 text-[11px]">
                <div><kbd className="px-1.5 py-0.5 studio-elevated rounded">Ctrl+1..9</kbd> Switch tabs</div>
                <div><kbd className="px-1.5 py-0.5 studio-elevated rounded">Ctrl+N</kbd> New documentary</div>
                <div><kbd className="px-1.5 py-0.5 studio-elevated rounded">Space</kbd> Play/Pause in Editor</div>
              </div>
            </div>
            <div className="flex justify-end">
              <Button variant="primary" size="sm" onClick={() => setShowHelp(false)}>
                Close
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
