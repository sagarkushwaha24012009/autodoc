import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Clock,
  Film,
  FolderOpen,
  HardDrive,
  Play,
  PlusCircle,
} from 'lucide-react';
import { useStudioStore } from '../store/useStudioStore';
import { Badge, Button, Card, EmptyState, ProgressBar, formatBytes, statusTone } from '../components/ui';

export function DashboardPage() {
  const { dashboard, projects, appInfo, setActiveNav, selectProject } = useStudioStore();

  const handleResumeOrOpen = async (projectId: string, status: string) => {
    await selectProject(projectId);
    if (status === 'paused' || status === 'failed') {
      await window.autoDoc.pipeline.resume(projectId);
    }
    setActiveNav('production_queue');
  };

  const stats = [
    {
      label: 'Total Projects',
      value: dashboard?.totalProjects ?? 0,
      icon: <Film className="w-4 h-4 text-cyan-400" />,
    },
    {
      label: 'Completed Videos',
      value: dashboard?.completedVideos ?? 0,
      icon: <CheckCircle2 className="w-4 h-4 text-emerald-400" />,
    },
    {
      label: 'Active / Queued',
      value: (dashboard?.activeProductions ?? 0) + (dashboard?.queuedTasks ?? 0),
      icon: <Clock className="w-4 h-4 text-amber-400" />,
    },
    {
      label: 'Failed Stages',
      value: dashboard?.failedTasks ?? 0,
      icon: <AlertCircle className="w-4 h-4 text-rose-400" />,
    },
    {
      label: 'Storage Used',
      value: formatBytes(dashboard?.totalStorageBytes ?? 0),
      icon: <HardDrive className="w-4 h-4 text-slate-400" />,
    },
  ];

  return (
    <div className="space-y-5 max-w-7xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight studio-text-primary">Studio Dashboard</h1>
          <p className="text-xs studio-text-secondary mt-0.5">
            Automated documentary pipeline overview, active tasks, and project recovery.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          {appInfo && (
            <Badge tone={appInfo.ffmpegReady && appInfo.ffprobeReady ? 'success' : 'danger'}>
              {appInfo.ffmpegReady && appInfo.ffprobeReady ? 'FFmpeg & FFprobe Ready' : 'FFmpeg Unavailable'}
            </Badge>
          )}
          <Button variant="primary" onClick={() => setActiveNav('new_production')}>
            <PlusCircle className="w-4 h-4" />
            New Documentary
          </Button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {stats.map((st) => (
          <Card key={st.label} className="p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs studio-text-secondary">{st.label}</span>
              {st.icon}
            </div>
            <div className="text-2xl font-semibold tabular-nums studio-text-primary">{st.value}</div>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Recent Projects */}
        <Card className="lg:col-span-2 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold studio-text-primary">Recent Productions</h2>
            <Button variant="ghost" size="sm" onClick={() => setActiveNav('projects')}>
              View All
            </Button>
          </div>

          {projects.length === 0 ? (
            <EmptyState
              icon={<Film className="w-5 h-5" />}
              title="No documentaries yet"
              description="Enter one documentary idea and click Start Full Production to research, script, narrate, illustrate, edit, and render a complete YouTube-ready video."
              action={
                <Button variant="primary" size="sm" onClick={() => setActiveNav('new_production')}>
                  <PlusCircle className="w-4 h-4" /> Create First Documentary
                </Button>
              }
            />
          ) : (
            <div className="space-y-2.5">
              {(dashboard?.recentProjects ?? projects.slice(0, 6)).map((proj) => (
                <div
                  key={proj.id}
                  className="p-3 rounded-lg studio-elevated flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium studio-text-primary truncate">{proj.name}</span>
                      <Badge tone={statusTone(proj.status)}>{proj.status.replace('_', ' ')}</Badge>
                    </div>
                    <div className="flex items-center gap-3 text-[11px] studio-text-muted">
                      <span>Stage: {proj.currentStage.replace(/_/g, ' ')}</span>
                      <span>·</span>
                      <span>{proj.activeModel || 'Pending model'}</span>
                      <span>·</span>
                      <span>{formatBytes(proj.storageBytes)}</span>
                    </div>
                    <ProgressBar
                      value={proj.overallProgress}
                      tone={proj.status === 'failed' ? 'danger' : proj.status === 'completed' ? 'success' : 'info'}
                    />
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {(proj.status === 'paused' || proj.status === 'failed') && (
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => void handleResumeOrOpen(proj.id, proj.status)}
                      >
                        <Play className="w-3.5 h-3.5" /> Resume
                      </Button>
                    )}
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={async () => {
                        await selectProject(proj.id);
                        setActiveNav(proj.status === 'completed' ? 'video_editor' : 'production_queue');
                      }}
                    >
                      <FolderOpen className="w-3.5 h-3.5" /> Open
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        {/* Recent Activity */}
        <Card className="p-4 space-y-3 flex flex-col">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold studio-text-primary flex items-center gap-2">
              <Activity className="w-4 h-4 text-cyan-400" />
              Recent Activity
            </h2>
          </div>

          <div className="space-y-2 overflow-y-auto max-h-[420px] pr-1">
            {(dashboard?.recentActivity ?? []).length === 0 ? (
              <p className="text-xs studio-text-muted py-6 text-center">No recent pipeline logs.</p>
            ) : (
              dashboard!.recentActivity.map((log) => (
                <div key={log.id} className="p-2.5 rounded-lg studio-elevated text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <Badge tone={statusTone(log.level === 'error' ? 'failed' : log.level === 'warn' ? 'warning' : log.level === 'success' ? 'completed' : 'info')}>
                      {log.category}
                    </Badge>
                    <span className="text-[10px] studio-text-muted tabular-nums">
                      {new Date(log.createdAt).toLocaleTimeString()}
                    </span>
                  </div>
                  <p className="studio-text-secondary leading-snug">{log.message}</p>
                </div>
              ))
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
