import { useMemo, useState } from 'react';
import {
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Music,
  RefreshCw,
  Replace,
  Search,
  Video,
} from 'lucide-react';
import type { AssetKind, AssetRecord } from '@shared/types';
import { mediaUrl, useStudioStore } from '../store/useStudioStore';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  formatBytes,
  formatDuration,
  inputCls,
} from '../components/ui';

const KIND_FILTERS: Array<{ id: AssetKind | 'all'; label: string }> = [
  { id: 'all', label: 'All Assets' },
  { id: 'image', label: 'Scene Images' },
  { id: 'character_reference', label: 'Characters' },
  { id: 'voiceover', label: 'Voiceover' },
  { id: 'transcript', label: 'Transcripts' },
  { id: 'music', label: 'Music' },
  { id: 'sfx', label: 'SFX' },
  { id: 'clip', label: 'Clips' },
  { id: 'thumbnail', label: 'Thumbnails' },
  { id: 'export', label: 'Exports' },
];

export function AssetLibraryPage() {
  const { currentBundle, refreshCurrentBundle, setErrorBanner, setActiveNav } = useStudioStore();
  const [kindFilter, setKindFilter] = useState<AssetKind | 'all'>('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const assets = currentBundle?.assets ?? [];
  const filtered = useMemo(() => {
    return assets.filter((a) => {
      if (kindFilter !== 'all' && a.kind !== kindFilter) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        return (
          a.name.toLowerCase().includes(q) ||
          (a.sceneId ?? '').toLowerCase().includes(q) ||
          (a.prompt ?? '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [assets, kindFilter, search]);

  const selected: AssetRecord | null = filtered.find((a) => a.id === selectedId) ?? filtered[0] ?? null;

  if (!currentBundle) {
    return (
      <EmptyState
        icon={<ImageIcon className="w-5 h-5" />}
        title="No Project Selected"
        description="Select a documentary project to browse its generated images, character sheets, voiceovers, thumbnails, and exports."
        action={<Button variant="primary" onClick={() => setActiveNav('projects')}>Browse Projects</Button>}
      />
    );
  }

  const handleRegenerate = async (asset: AssetRecord) => {
    setBusyId(asset.id);
    try {
      await window.autoDoc.pipeline.regenerateAsset(currentBundle.project.id, asset.id);
      await refreshCurrentBundle();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleReplace = async (asset: AssetRecord) => {
    const ext = asset.kind === 'voiceover' || asset.kind === 'music' || asset.kind === 'sfx' ? ['wav', 'mp3'] : ['png', 'jpg', 'jpeg', 'webp'];
    const picked = await window.autoDoc.app.selectFile([{ name: 'Media Asset', extensions: ext }]);
    if (!picked) return;
    setBusyId(asset.id);
    try {
      await window.autoDoc.pipeline.replaceAsset(currentBundle.project.id, asset.id, picked);
      await refreshCurrentBundle();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="max-w-7xl mx-auto space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight studio-text-primary">Asset Library</h1>
          <p className="text-xs studio-text-secondary mt-0.5">
            {currentBundle.project.name} · {assets.length} total assets tracked
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => void window.autoDoc.app.openFolder(currentBundle.project.rootPath)}>
          <FolderOpen className="w-3.5 h-3.5" /> Open Project Folder
        </Button>
      </div>

      {/* Filters */}
      <Card className="p-3 space-y-2.5">
        <div className="relative">
          <Search className="w-4 h-4 studio-text-muted absolute left-3 top-2.5" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by scene ID (#0-12), name, or prompt..."
            className={`${inputCls} pl-9`}
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {KIND_FILTERS.map((f) => (
            <Button
              key={f.id}
              size="sm"
              variant={kindFilter === f.id ? 'primary' : 'ghost'}
              onClick={() => setKindFilter(f.id)}
            >
              {f.label}
            </Button>
          ))}
        </div>
      </Card>

      {filtered.length === 0 ? (
        <EmptyState
          icon={<ImageIcon className="w-5 h-5" />}
          title="No assets in this view"
          description="Assets appear automatically as each stage of the documentary pipeline completes."
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Asset Grid */}
          <div className="lg:col-span-2 grid grid-cols-2 sm:grid-cols-3 gap-3 max-h-[640px] overflow-y-auto pr-1">
            {filtered.map((a) => {
              const isImg = a.mimeType.startsWith('image/');
              const isSelected = selected?.id === a.id;
              return (
                <div
                  key={a.id}
                  onClick={() => setSelectedId(a.id)}
                  className={`studio-surface rounded-xl overflow-hidden cursor-pointer border transition-colors ${
                    isSelected ? 'border-cyan-500 ring-1 ring-cyan-500/40' : 'studio-border hover:border-[var(--border-strong)]'
                  }`}
                >
                  <div className="h-28 bg-[var(--bg-elevated)] flex items-center justify-center overflow-hidden">
                    {isImg ? (
                      <img src={mediaUrl(a.filePath)} alt={a.name} className="w-full h-full object-cover" />
                    ) : a.mimeType.startsWith('video/') ? (
                      <Video className="w-7 h-7 text-cyan-400" />
                    ) : a.mimeType.startsWith('audio/') ? (
                      <Music className="w-7 h-7 text-emerald-400" />
                    ) : (
                      <FileText className="w-7 h-7 studio-text-muted" />
                    )}
                  </div>
                  <div className="p-2.5 space-y-1">
                    <div className="text-xs font-medium studio-text-primary truncate">{a.name}</div>
                    <div className="flex items-center justify-between text-[10px] studio-text-muted">
                      <span>{a.kind.replace('_', ' ')}</span>
                      <span>{formatBytes(a.sizeBytes)}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Inspector */}
          {selected && (
            <Card className="p-4 space-y-3 h-fit">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold studio-text-primary truncate">{selected.name}</h3>
                <Badge tone={selected.verified ? 'success' : 'warning'}>
                  {selected.verified ? 'Verified' : 'Unverified'}
                </Badge>
              </div>

              {selected.mimeType.startsWith('image/') && (
                <img
                  src={mediaUrl(selected.filePath)}
                  alt={selected.name}
                  className="w-full rounded-lg aspect-video object-cover bg-black"
                />
              )}
              {selected.mimeType.startsWith('audio/') && (
                <audio controls src={mediaUrl(selected.filePath)} className="w-full h-9" />
              )}
              {selected.mimeType.startsWith('video/') && (
                <video controls src={mediaUrl(selected.filePath)} className="w-full rounded-lg aspect-video bg-black" />
              )}

              <div className="space-y-1.5 text-xs studio-text-secondary">
                <div><strong>Type:</strong> {selected.kind}</div>
                {selected.sceneId && <div><strong>Scene ID:</strong> {selected.sceneId}</div>}
                {selected.width && selected.height && <div><strong>Resolution:</strong> {selected.width}×{selected.height}</div>}
                {selected.durationSec !== null && <div><strong>Duration:</strong> {formatDuration(selected.durationSec)}</div>}
                <div><strong>Model:</strong> {selected.provider || 'local'} · {selected.model || '—'}</div>
                <div><strong>Size:</strong> {formatBytes(selected.sizeBytes)}</div>
              </div>

              {selected.prompt && (
                <div className="p-2.5 rounded-lg studio-elevated text-[11px] studio-text-secondary max-h-36 overflow-y-auto">
                  <div className="font-semibold studio-text-primary mb-1">Prompt</div>
                  {selected.prompt}
                </div>
              )}

              <div className="flex flex-wrap gap-2 pt-2 border-t studio-border">
                {(selected.kind === 'image' || selected.kind === 'character_reference') && (
                  <Button
                    size="sm"
                    variant="primary"
                    loading={busyId === selected.id}
                    onClick={() => void handleRegenerate(selected)}
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Regenerate
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  loading={busyId === selected.id}
                  onClick={() => void handleReplace(selected)}
                >
                  <Replace className="w-3.5 h-3.5" /> Replace File
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void window.autoDoc.app.openFolder(selected.filePath)}
                >
                  <FolderOpen className="w-3.5 h-3.5" /> Reveal
                </Button>
              </div>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
