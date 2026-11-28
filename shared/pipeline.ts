export const PIPELINE_STAGES = [
  { index: 1, key: 'topic_research', name: '01. Topic Research', optional: false },
  { index: 2, key: 'research_verification', name: '02. Research Verification', optional: false },
  { index: 3, key: 'script_generation', name: '03. Documentary Script Generation', optional: false },
  { index: 4, key: 'script_quality_review', name: '04. Script Quality Review', optional: false },
  { index: 5, key: 'voiceover_generation', name: '05. Voiceover Generation', optional: false },
  { index: 6, key: 'voiceover_quality_check', name: '06. Voiceover Quality Check', optional: false },
  { index: 7, key: 'voiceover_transcription', name: '07. Voiceover Transcription', optional: false },
  { index: 8, key: 'timestamp_scene_analysis', name: '08. Timestamp and Scene Analysis', optional: false },
  { index: 9, key: 'character_identification', name: '09. Character Identification', optional: false },
  { index: 10, key: 'character_prompt_generation', name: '10. Character Reference Prompt Generation', optional: false },
  { index: 11, key: 'character_image_generation', name: '11. Character Reference Image Generation', optional: false },
  { index: 12, key: 'scene_prompt_generation', name: '12. Scene Prompt Generation', optional: false },
  { index: 13, key: 'storyboard_generation', name: '13. Storyboard Generation', optional: false },
  { index: 14, key: 'image_generation', name: '14. Image Generation', optional: false },
  { index: 15, key: 'special_clips_generation', name: '15. Special Animated Clips Generation', optional: true },
  { index: 16, key: 'asset_verification', name: '16. Asset Verification', optional: false },
  { index: 17, key: 'timeline_construction', name: '17. Timeline Construction', optional: false },
  { index: 18, key: 'automated_video_editing', name: '18. Automated Video Editing', optional: false },
  { index: 19, key: 'captions_generation', name: '19. Captions Generation and Synchronization', optional: false },
  { index: 20, key: 'music_sound_design', name: '20. Music and Sound Design', optional: false },
  { index: 21, key: 'thumbnail_generation', name: '21. Thumbnail Generation', optional: false },
  { index: 22, key: 'metadata_generation', name: '22. Metadata Generation', optional: false },
  { index: 23, key: 'final_quality_control', name: '23. Final Quality Control', optional: false },
  { index: 24, key: 'video_rendering', name: '24. Video Rendering', optional: false },
  { index: 25, key: 'final_video_verification', name: '25. Final Video Verification', optional: false },
  { index: 26, key: 'project_packaging', name: '26. Project Packaging', optional: false },
  { index: 27, key: 'youtube_upload_preparation', name: '27. YouTube Upload Preparation', optional: true },
  { index: 28, key: 'user_publishing_approval', name: '28. User Publishing Approval', optional: true },
  { index: 29, key: 'youtube_upload', name: '29. YouTube Upload', optional: true },
  { index: 30, key: 'upload_verification', name: '30. Upload Verification', optional: true },
] as const;

export type PipelineStageKey = (typeof PIPELINE_STAGES)[number]['key'];

export type StageStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'paused'
  | 'skipped'
  | 'waiting_approval'
  | 'cancelled';

export type ProjectStatus =
  | 'draft'
  | 'queued'
  | 'running'
  | 'paused'
  | 'failed'
  | 'waiting_approval'
  | 'completed'
  | 'cancelled'
  | 'archived';

export const CAMERA_MOVEMENTS = [
  'Slow Zoom In',
  'Fast Zoom In',
  'Slow Zoom Out',
  'Fast Zoom Out',
  'Dramatic Push-In',
  'Cinematic Pull-Back',
  'Detail Zoom',
  'Focused Zoom',
  'Pan Left',
  'Pan Right',
  'Pan Up',
  'Pan Down',
  'Diagonal Pan',
  'Tracking Movement',
  'Parallax Animation',
  'Foreground and Background Separation',
  '2.5D Camera Movement',
  'Depth-Based Animation',
  'Focus Shifting',
  'Motion-Based Scene Reveal',
] as const;

export type CameraMovement = (typeof CAMERA_MOVEMENTS)[number];

export const TRANSITIONS = [
  'Zoom-In',
  'Zoom-Out',
  'Slide Left',
  'Slide Right',
  'Slide Up',
  'Slide Down',
  'Push',
  'Pull',
  'Fade',
  'Cross-Dissolve',
  'Pop-Up',
  'Scale-Up',
  'Scale-Down',
  'Whip-Pan',
  'Motion Blur',
  'Mask Reveal',
  'Shape-Based Transition',
  'Object-Based Transition',
  'Match Cut',
  'Split-Screen',
  'Flash',
  'Swipe',
  'Circular Reveal',
  'Directional Wipe',
] as const;

export type TransitionType = (typeof TRANSITIONS)[number];

export const MOTION_GRAPHICS = [
  'None',
  'Thought bubbles',
  'Speech bubbles',
  'Floating icons',
  'Notification cards',
  'Animated arrows',
  'Highlights',
  'Circles',
  'Question marks',
  'Exclamation marks',
  'Animated lines',
  'Reaction graphics',
  'Message bubbles',
  'UI pop-ups',
  'Floating symbols',
  'Animated diagrams',
  'Visual comparisons',
  'Split-screen compositions',
  'Background particles',
  'Animated labels',
  'Callout graphics',
] as const;

export type MotionGraphicType = (typeof MOTION_GRAPHICS)[number];

export const CAPTION_ANIMATIONS = [
  'Pop-Up',
  'Word-by-Word Highlighting',
  'Slide-In',
  'Fade-In',
  'Scale-Up',
  'Typewriter',
  'Keyword Emphasis',
  'Text Mask Reveal',
  'Smooth Text Transitions',
] as const;

export type CaptionAnimation = (typeof CAPTION_ANIMATIONS)[number];

export const EMOTION_MODES = [
  'curiosity',
  'comedy',
  'surprise',
  'tension',
  'emotional_moment',
  'crowded_scene',
  'explanation',
  'philosophical_ending',
  'call_to_action',
] as const;

export type EmotionMode = (typeof EMOTION_MODES)[number];

export type TimelineStatusLabel =
  | 'MATCHED'
  | 'NEEDS REVIEW'
  | 'MISSING IMAGE'
  | 'WRONG IMAGE'
  | 'DUPLICATE'
  | 'TIMING ISSUE';

export const PROJECT_FOLDERS = [
  'research',
  'script',
  'voiceover',
  'transcript',
  'character_references',
  'scene_prompts',
  'images',
  'clips',
  'music',
  'sound_effects',
  'captions',
  'thumbnail',
  'timeline',
  'exports',
  'logs',
  'project_data',
] as const;
