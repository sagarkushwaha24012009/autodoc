import { useEffect, useState } from 'react';
import { BookOpen, Download, History, Lock, Plus, RotateCcw, Save, Upload } from 'lucide-react';
import type { PromptVersionRecord } from '@shared/types';
import { useStudioStore } from '../store/useStudioStore';
import { AlertBox, Badge, Button, Card, Field, inputCls } from '../components/ui';

export function PromptLibraryPage() {
  const { prompts, refreshPrompts, refreshSettings, setErrorBanner } = useStudioStore();
  const [selectedId, setSelectedId] = useState<string>('prompt-scene-style-lock');
  const [draftContent, setDraftContent] = useState('');
  const [note, setNote] = useState('');
  const [versions, setVersions] = useState<PromptVersionRecord[]>([]);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newBody, setNewBody] = useState('');

  const selected = prompts.find((p) => p.id === selectedId) ?? prompts[0] ?? null;

  useEffect(() => {
    if (selected) {
      setDraftContent(selected.content);
      void window.autoDoc.prompts.getVersions(selected.id).then(setVersions);
    }
  }, [selected?.id, selected?.version]);

  const handleSave = async () => {
    if (!selected) return;
    try {
      await window.autoDoc.prompts.update(selected.id, draftContent, note || 'Edited in Prompt Library');
      setNote('');
      await refreshPrompts();
      await refreshSettings();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExport = async () => {
    const json = await window.autoDoc.prompts.exportAll();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'autodoc-prompts.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = async () => {
    const file = await window.autoDoc.app.selectFile([{ name: 'JSON', extensions: ['json'] }]);
    if (!file) return;
    const res = await fetch(`autodoc-media://local?path=${encodeURIComponent(file)}`);
    if (!res.ok) {
      setErrorBanner('Place the JSON file inside your workspace/Documents AutoDoc folder or paste directly.');
      return;
    }
    const text = await res.text();
    await window.autoDoc.prompts.importAll(text);
    await refreshPrompts();
  };

  return (
    <div className="max-w-7xl mx-auto space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight studio-text-primary">Prompt Library & Style Lock</h1>
          <p className="text-xs studio-text-secondary mt-0.5">
            Manage script, character reference, verbatim visual style lock, video editing, thumbnail, and metadata prompts with full version history.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => void handleImport()}>
            <Upload className="w-3.5 h-3.5" /> Import JSON
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void handleExport()}>
            <Download className="w-3.5 h-3.5" /> Export JSON
          </Button>
          <Button size="sm" variant="primary" onClick={() => setCreating(true)}>
            <Plus className="w-3.5 h-3.5" /> New Custom Prompt
          </Button>
        </div>
      </div>

      {creating && (
        <Card className="p-4 space-y-3">
          <h3 className="text-sm font-semibold studio-text-primary">Create Custom Prompt</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <Field label="Name">
              <input value={newName} onChange={(e) => setNewName(e.target.value)} className={inputCls} />
            </Field>
            <Field label="Description">
              <input value={newDesc} onChange={(e) => setNewDesc(e.target.value)} className={inputCls} />
            </Field>
          </div>
          <Field label="Prompt Content">
            <textarea rows={4} value={newBody} onChange={(e) => setNewBody(e.target.value)} className={inputCls} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setCreating(false)}>Cancel</Button>
            <Button
              size="sm"
              variant="primary"
              onClick={async () => {
                if (!newName.trim() || !newBody.trim()) return;
                const created = await window.autoDoc.prompts.createCustom({
                  name: newName.trim(),
                  description: newDesc.trim(),
                  content: newBody.trim(),
                });
                setCreating(false);
                setNewName('');
                setNewDesc('');
                setNewBody('');
                await refreshPrompts();
                setSelectedId(created.id);
              }}
            >
              Create Prompt
            </Button>
          </div>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Prompt List */}
        <Card className="p-2.5 space-y-1 h-fit">
          {prompts.map((p) => (
            <button
              key={p.id}
              onClick={() => setSelectedId(p.id)}
              className={`w-full text-left p-2.5 rounded-lg text-xs space-y-1 cursor-pointer transition-colors ${
                selected?.id === p.id
                  ? 'bg-cyan-500/15 border border-cyan-500/30'
                  : 'hover:bg-[var(--bg-hover)] border border-transparent'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold studio-text-primary flex items-center gap-1.5">
                  <BookOpen className="w-3.5 h-3.5 text-cyan-400" />
                  {p.name}
                </span>
                <Badge tone="neutral">v{p.version}</Badge>
              </div>
              <div className="studio-text-muted line-clamp-1">{p.category}</div>
            </button>
          ))}
        </Card>

        {/* Editor & History */}
        {selected && (
          <div className="lg:col-span-2 space-y-4">
            <Card className="p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold studio-text-primary">{selected.name}</h2>
                  <p className="text-xs studio-text-secondary">{selected.description}</p>
                </div>
                {selected.id === 'prompt-scene-style-lock' && (
                  <Badge tone={selected.isLockedVerbatim ? 'success' : 'warning'}>
                    <Lock className="w-3 h-3" />
                    {selected.isLockedVerbatim ? 'User Verbatim Style Locked' : 'Default Preset (Paste Yours to Lock)'}
                  </Badge>
                )}
              </div>

              {selected.id === 'prompt-scene-style-lock' && (
                <AlertBox tone="info" title="Verbatim Style Lock Rule">
                  Every character in this field is appended verbatim (never shortened or paraphrased) to every scene image prompt. Paste your exact custom style phrase and save to lock it.
                </AlertBox>
              )}

              <textarea
                rows={10}
                value={draftContent}
                onChange={(e) => setDraftContent(e.target.value)}
                className={`${inputCls} font-mono text-xs leading-relaxed`}
              />

              <div className="flex flex-wrap items-center justify-between gap-3">
                <input
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Optional change note for version history..."
                  className={`${inputCls} max-w-xs`}
                />
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={async () => {
                      await window.autoDoc.prompts.resetDefault(selected.id);
                      await refreshPrompts();
                    }}
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> Reset Default
                  </Button>
                  <Button size="sm" variant="primary" onClick={() => void handleSave()}>
                    <Save className="w-3.5 h-3.5" /> Save Version
                  </Button>
                </div>
              </div>
            </Card>

            <Card className="p-4 space-y-2.5">
              <h3 className="text-xs font-semibold studio-text-primary flex items-center gap-1.5">
                <History className="w-3.5 h-3.5 text-cyan-400" />
                Version History ({versions.length})
              </h3>
              <div className="space-y-2 max-h-56 overflow-y-auto">
                {versions.map((v) => (
                  <div key={v.id} className="p-2.5 rounded-lg studio-elevated text-xs flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-medium studio-text-primary">
                        v{v.version} · {v.note}
                      </div>
                      <div className="text-[11px] studio-text-muted truncate">{v.content}</div>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setDraftContent(v.content)}
                    >
                      Load
                    </Button>
                  </div>
                ))}
              </div>
            </Card>
          </div>
        )}
      </div>
    </div>
  );
}
