import { useEffect } from 'react';
import { Loader2 } from 'lucide-react';
import { AppShell } from './components/AppShell';
import { useStudioStore } from './store/useStudioStore';
import { DashboardPage } from './pages/DashboardPage';
import { NewProductionPage } from './pages/NewProductionPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { ProductionQueuePage } from './pages/ProductionQueuePage';
import { AssetLibraryPage } from './pages/AssetLibraryPage';
import { VideoEditorPage } from './pages/VideoEditorPage';
import { PublishingPage } from './pages/PublishingPage';
import { AIModelsPage } from './pages/AIModelsPage';
import { PromptLibraryPage } from './pages/PromptLibraryPage';
import { SettingsPage } from './pages/SettingsPage';

export function App() {
  const { activeNav, loading, init } = useStudioStore();

  useEffect(() => {
    let cleanup: (() => void) | undefined;
    void init().then((fn) => {
      cleanup = fn;
    });
    return () => {
      cleanup?.();
    };
  }, [init]);

  if (loading) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-[#0b0d12] text-slate-300 gap-2.5 text-sm">
        <Loader2 className="w-5 h-5 animate-spin text-cyan-400" />
        <span>Initializing AutoDoc Studio...</span>
      </div>
    );
  }

  return (
    <AppShell>
      {activeNav === 'dashboard' && <DashboardPage />}
      {activeNav === 'new_production' && <NewProductionPage />}
      {activeNav === 'projects' && <ProjectsPage />}
      {activeNav === 'production_queue' && <ProductionQueuePage />}
      {activeNav === 'asset_library' && <AssetLibraryPage />}
      {activeNav === 'video_editor' && <VideoEditorPage />}
      {activeNav === 'publishing' && <PublishingPage />}
      {activeNav === 'ai_models' && <AIModelsPage />}
      {activeNav === 'prompt_library' && <PromptLibraryPage />}
      {activeNav === 'settings' && <SettingsPage />}
    </AppShell>
  );
}

export default App;
