import { contextBridge, ipcRenderer } from 'electron';
import type { AutoDocApi } from '@shared/ipc';

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const api: AutoDocApi = {
  app: {
    getInfo: () => ipcRenderer.invoke('app:getInfo'),
    openFolder: (targetPath) => ipcRenderer.invoke('app:openFolder', targetPath),
    selectDirectory: (title) => ipcRenderer.invoke('app:selectDirectory', title),
    selectFile: (filters) => ipcRenderer.invoke('app:selectFile', filters),
    getDashboard: () => ipcRenderer.invoke('app:getDashboard'),
    getNotifications: () => ipcRenderer.invoke('app:getNotifications'),
    markNotificationRead: (id) => ipcRenderer.invoke('app:markNotificationRead', id),
  },
  projects: {
    list: () => ipcRenderer.invoke('projects:list'),
    getBundle: (projectId) => ipcRenderer.invoke('projects:getBundle', projectId),
    create: (input) => ipcRenderer.invoke('projects:create', input),
    updateConfig: (projectId, config) => ipcRenderer.invoke('projects:updateConfig', projectId, config),
    rename: (projectId, name) => ipcRenderer.invoke('projects:rename', projectId, name),
    duplicate: (projectId) => ipcRenderer.invoke('projects:duplicate', projectId),
    archive: (projectId, archived) => ipcRenderer.invoke('projects:archive', projectId, archived),
    delete: (projectId) => ipcRenderer.invoke('projects:delete', projectId),
    saveScript: (projectId, script) => ipcRenderer.invoke('projects:saveScript', projectId, script),
    saveTimeline: (projectId, timeline) => ipcRenderer.invoke('projects:saveTimeline', projectId, timeline),
    saveYoutubeMetadata: (projectId, metadata) => ipcRenderer.invoke('projects:saveYoutubeMetadata', projectId, metadata),
    selectThumbnail: (projectId, thumbnailId) => ipcRenderer.invoke('projects:selectThumbnail', projectId, thumbnailId),
  },
  pipeline: {
    start: (projectId, fromStage) => ipcRenderer.invoke('pipeline:start', projectId, fromStage),
    pause: (projectId) => ipcRenderer.invoke('pipeline:pause', projectId),
    resume: (projectId) => ipcRenderer.invoke('pipeline:resume', projectId),
    cancel: (projectId) => ipcRenderer.invoke('pipeline:cancel', projectId),
    retryStage: (projectId, stageKey) => ipcRenderer.invoke('pipeline:retryStage', projectId, stageKey),
    skipStage: (projectId, stageKey) => ipcRenderer.invoke('pipeline:skipStage', projectId, stageKey),
    approveCharacters: (projectId) => ipcRenderer.invoke('pipeline:approveCharacters', projectId),
    regenerateAsset: (projectId, assetId) => ipcRenderer.invoke('pipeline:regenerateAsset', projectId, assetId),
    replaceAsset: (projectId, assetId, sourceFilePath) =>
      ipcRenderer.invoke('pipeline:replaceAsset', projectId, assetId, sourceFilePath),
    suggestTrendingTopics: (niche, language) => ipcRenderer.invoke('pipeline:suggestTrendingTopics', niche, language),
    renderVideo: (projectId, preset, previewOnly) =>
      ipcRenderer.invoke('pipeline:renderVideo', projectId, preset, previewOnly),
    cancelRender: (projectId) => ipcRenderer.invoke('pipeline:cancelRender', projectId),
    probeVoices: () => ipcRenderer.invoke('pipeline:probeVoices'),
    previewVoice: (voice, stylePrompt, sampleText) =>
      ipcRenderer.invoke('pipeline:previewVoice', voice, stylePrompt, sampleText),
  },
  youtube: {
    saveOAuthClient: (clientId, clientSecret) => ipcRenderer.invoke('youtube:saveOAuthClient', clientId, clientSecret),
    connect: () => ipcRenderer.invoke('youtube:connect'),
    disconnect: () => ipcRenderer.invoke('youtube:disconnect'),
    getConnectionStatus: () => ipcRenderer.invoke('youtube:getConnectionStatus'),
    approvePublicUpload: (projectId, approved) => ipcRenderer.invoke('youtube:approvePublicUpload', projectId, approved),
    upload: (projectId, privacyOverride) => ipcRenderer.invoke('youtube:upload', projectId, privacyOverride),
  },
  publishing: {
    getUplikaStatus: () => ipcRenderer.invoke('publishing:getUplikaStatus'),
    saveUplikaKey: (apiKey) => ipcRenderer.invoke('publishing:saveUplikaKey', apiKey),
    removeUplikaKey: () => ipcRenderer.invoke('publishing:removeUplikaKey'),
    setUplikaEnabled: (enabled) => ipcRenderer.invoke('publishing:setUplikaEnabled', enabled),
    setUplikaWorkspace: (workspaceId) => ipcRenderer.invoke('publishing:setUplikaWorkspace', workspaceId),
    testUplikaConnection: () => ipcRenderer.invoke('publishing:testUplikaConnection'),
    createYouTubeConnectLink: () => ipcRenderer.invoke('publishing:createYouTubeConnectLink'),
    openUplikaConnectionsDashboard: () => ipcRenderer.invoke('publishing:openUplikaConnectionsDashboard'),
    disconnectUplikaAccount: (accountId) => ipcRenderer.invoke('publishing:disconnectUplikaAccount', accountId),
    refreshUplikaAccount: (accountId) => ipcRenderer.invoke('publishing:refreshUplikaAccount', accountId),
    getUplikaQuota: () => ipcRenderer.invoke('publishing:getUplikaQuota'),
    listJobs: (projectId) => ipcRenderer.invoke('publishing:listJobs', projectId),
    prepareJob: (projectId) => ipcRenderer.invoke('publishing:prepareJob', projectId),
    validateMetadata: (input) => ipcRenderer.invoke('publishing:validateMetadata', input),
    startUpload: (input) => ipcRenderer.invoke('publishing:startUpload', input),
    retryJob: (jobId) => ipcRenderer.invoke('publishing:retryJob', jobId),
    cancelJob: (jobId) => ipcRenderer.invoke('publishing:cancelJob', jobId),
    refreshJobStatus: (jobId) => ipcRenderer.invoke('publishing:refreshJobStatus', jobId),
  },
  models: {
    listProviders: () => ipcRenderer.invoke('models:listProviders'),
    listModels: () => ipcRenderer.invoke('models:listModels'),
    saveApiKey: (providerId, apiKey) => ipcRenderer.invoke('models:saveApiKey', providerId, apiKey),
    clearApiKey: (providerId) => ipcRenderer.invoke('models:clearApiKey', providerId),
    updateProvider: (providerId, patch) => ipcRenderer.invoke('models:updateProvider', providerId, patch),
    updateModel: (modelId, capability, patch) => ipcRenderer.invoke('models:updateModel', modelId, capability, patch),
    testProvider: (providerId) => ipcRenderer.invoke('models:testProvider', providerId),
    discoverFreeModels: (providerId) => ipcRenderer.invoke('models:discoverFreeModels', providerId),
    getRouterStatus: () => ipcRenderer.invoke('models:getRouterStatus'),
    clearCooldowns: (providerId) => ipcRenderer.invoke('models:clearCooldowns', providerId),
    runSmartTask: (input) => ipcRenderer.invoke('models:runSmartTask', input),
    listFallbackLogs: () => ipcRenderer.invoke('models:listFallbackLogs'),
    listUsageMetrics: () => ipcRenderer.invoke('models:listUsageMetrics'),
  },
  localAi: {
    detectRuntimes: () => ipcRenderer.invoke('localAi:detectRuntimes'),
    getSystemResources: () => ipcRenderer.invoke('localAi:getSystemResources'),
    listCatalog: () => ipcRenderer.invoke('localAi:listCatalog'),
    installRuntimeHelper: (runtimeId) => ipcRenderer.invoke('localAi:installRuntimeHelper', runtimeId),
    downloadModel: (catalogId) => ipcRenderer.invoke('localAi:downloadModel', catalogId),
    cancelDownload: (catalogId) => ipcRenderer.invoke('localAi:cancelDownload', catalogId),
    deleteModel: (catalogId) => ipcRenderer.invoke('localAi:deleteModel', catalogId),
    setTaskOverride: (taskKey, modelKeyOrAuto) => ipcRenderer.invoke('localAi:setTaskOverride', taskKey, modelKeyOrAuto),
  },
  prompts: {
    list: () => ipcRenderer.invoke('prompts:list'),
    getVersions: (promptId) => ipcRenderer.invoke('prompts:getVersions', promptId),
    update: (promptId, content, note) => ipcRenderer.invoke('prompts:update', promptId, content, note),
    createCustom: (input) => ipcRenderer.invoke('prompts:createCustom', input),
    resetDefault: (promptId) => ipcRenderer.invoke('prompts:resetDefault', promptId),
    exportAll: () => ipcRenderer.invoke('prompts:exportAll'),
    importAll: (jsonText) => ipcRenderer.invoke('prompts:importAll', jsonText),
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    update: (patch) => ipcRenderer.invoke('settings:update', patch),
  },
  events: {
    onPipelineProgress: (cb) => subscribe('event:pipelineProgress', cb),
    onRenderProgress: (cb) => subscribe('event:renderProgress', cb),
    onPublishingProgress: (cb) => subscribe('event:publishingProgress', cb),
    onRouteDecision: (cb) => subscribe('event:routeDecision', cb),
    onLocalDownloadProgress: (cb) => subscribe('event:localDownloadProgress', cb),
    onNotification: (cb) => subscribe('event:notification', cb),
    onLog: (cb) => subscribe('event:log', cb),
  },
};

contextBridge.exposeInMainWorld('autoDoc', api);
