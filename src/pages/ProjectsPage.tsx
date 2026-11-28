import { useMemo, useState } from 'react';
import {
  Archive,
  Copy,
  Edit3,
  FolderOpen,
  Play,
  PlusCircle,
  Search,
  Trash2,
} from 'lucide-react';
import { useStudioStore } from '../store/useStudioStore';
import {
  Badge,
  Button,
  Card,
  ConfirmModal,
  EmptyState,
  ProgressBar,
  formatBytes,
  inputCls,
  statusTone,
} from '../components/ui';

export function ProjectsPage() {
  const { projects, selectProject, setActiveNav, refreshAll, setErrorBanner } = useStudioStore();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('active_all');
  const [sortBy, setSortBy] = useState<'updated' | 'created' | 'name' | 'progress'>('updated');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);

  const filtered = useMemo(() => {
    return projects
      .filter((p) => {
        if (statusFilter === 'active_all' && p.status === 'archived') return false;
        if (statusFilter !== 'active_all' && statusFilter !== 'all' && p.status !== statusFilter) return false;
        if (search.trim()) {
          const q = search.toLowerCase();
          return p.name.toLowerCase().includes(q) || p.topic.toLowerCase().includes(q);
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'name') return a.name.localeCompare(b.name);
        if (sortBy === 'progress') return b.overallProgress - a.overallProgress;
        if (sortBy === 'created') return b.createdAt.localeCompare(a.createdAt);
        return b.updatedAt.localeCompare(a.updatedAt);
      });
  }, [projects, search, statusFilter, sortBy]);

  const handleRenameSubmit = async (projectId: string) => {
    if (!renameText.trim()) return;
    await window.autoDoc.projects.rename(projectId, renameText.trim());
    setRenamingId(null);
    await refreshAll();
  };

  return (
    <div className="max-w-7xl mx-auto space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight studio-text-primary">Documentary Projects</h1>
          <p className="text-xs studio-text-secondary mt-0.5">
            Search, open, duplicate, rename, archive, or resume interrupted documentary productions.
          </p>
        </div>
        <Button variant="primary" onClick={() => setActiveNav('new_production')}>
          <PlusCircle className="w-4 h-4" /> New Production
        </Button>
      </div>

      {/* Filters Bar */}
      <Card className="p-3 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 studio-text-muted absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search projects by title or topic..."
            className={`${inputCls} pl-9`}
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className={`${inputCls} w-44`}
        >
          <option value="active_all">All Non-Archived</option>
          <option value="all">Everything (Incl. Archived)</option>
          <option value="running">Running</option>
          <option value="paused">Paused</option>
          <option value="failed">Failed</option>
          <option value="waiting_approval">Waiting Approval</option>
          <option value="completed">Completed</option>
          <option value="draft">Draft</option>
          <option value="archived">Archived</option>
        </select>
        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
          className={`${inputCls} w-44`}
        >
          <option value="updated">Sort: Last Updated</option>
          <option value="created">Sort: Created Date</option>
          <option value="progress">Sort: Progress</option>
          <option value="name">Sort: Name</option>
        </select>
      </Card>

      {filtered.length === 0 ? (
        <EmptyState
          icon={<FolderOpen className="w-5 h-5" />}
          title="No matching projects"
          description="Create a new documentary production or adjust your search and status filters."
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {filtered.map((proj) => (
            <Card key={proj.id} className="p-4 flex flex-col justify-between gap-3">
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  {renamingId === proj.id ? (
                    <div className="flex items-center gap-2 flex-1">
                      <input
                        autoFocus
                        value={renameText}
                        onChange={(e) => setRenameText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void handleRenameSubmit(proj.id);
                          if (e.key === 'Escape') setRenamingId(null);
                        }}
                        className={inputCls}
                      />
                      <Button size="sm" variant="primary" onClick={() => void handleRenameSubmit(proj.id)}>
                        Save
                      </Button>
                    </div>
                  ) : (
                    <h3 className="text-sm font-semibold studio-text-primary leading-snug">{proj.name}</h3>
                  )}
                  <Badge tone={statusTone(proj.status)}>{proj.status.replace('_', ' ')}</Badge>
                </div>

                <p className="text-xs studio-text-secondary line-clamp-2">{proj.topic}</p>

                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] studio-text-muted tabular-nums">
                    <span>{proj.currentStage.replace(/_/g, ' ')}</span>
                    <span>{proj.overallProgress}%</span>
                  </div>
                  <ProgressBar
                    value={proj.overallProgress}
                    tone={proj.status === 'failed' ? 'danger' : proj.status === 'completed' ? 'success' : 'info'}
                  />
                </div>

                <div className="flex flex-wrap items-center gap-3 text-[11px] studio-text-muted pt-1">
                  <span>{proj.config.aspectRatio} · {proj.config.outputQuality}</span>
                  <span>Voice: {proj.config.narrationVoice}</span>
                  <span>{formatBytes(proj.storageBytes)}</span>
                  <span>Updated {new Date(proj.updatedAt).toLocaleDateString()}</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t studio-border">
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={async () => {
                      await selectProject(proj.id);
                      setActiveNav('production_queue');
                    }}
                  >
                    Open Monitor
                  </Button>
                  {(proj.status === 'paused' || proj.status === 'failed' || proj.status === 'draft') && (
                    <Button
                      size="sm"
                      variant="success"
                      onClick={async () => {
                        try {
                          await selectProject(proj.id);
                          await window.autoDoc.pipeline.resume(proj.id);
                          setActiveNav('production_queue');
                        } catch (err) {
                          setErrorBanner(err instanceof Error ? err.message : String(err));
                        }
                      }}
                    >
                      <Play className="w-3.5 h-3.5" /> {proj.status === 'draft' ? 'Start' : 'Resume'}
                    </Button>
                  )}
                </div>

                <div className="flex items-center gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    title="Open Folder"
                    onClick={() => void window.autoDoc.app.openFolder(proj.rootPath)}
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    title="Rename"
                    onClick={() => {
                      setRenamingId(proj.id);
                      setRenameText(proj.name);
                    }}
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    title="Duplicate"
                    onClick={async () => {
                      await window.autoDoc.projects.duplicate(proj.id);
                      await refreshAll();
                    }}
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    title={proj.status === 'archived' ? 'Unarchive' : 'Archive'}
                    onClick={async () => {
                      await window.autoDoc.projects.archive(proj.id, proj.status !== 'archived');
                      await refreshAll();
                    }}
                  >
                    <Archive className="w-3.5 h-3.5" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    title="Delete"
                    onClick={() => setDeleteTarget({ id: proj.id, name: proj.name })}
                  >
                    <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                  </Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Delete Documentary Project?"
        message={`This permanently removes "${deleteTarget?.name}" and its local project folder from disk. This action cannot be undone.`}
        confirmLabel="Delete Project"
        danger
        onCancel={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          await window.autoDoc.projects.delete(deleteTarget.id);
          setDeleteTarget(null);
          await refreshAll();
        }}
      />
    </div>
  );
}
