-- 0057_v6_play_audio_cinematic_defaults — extend per-game play defaults to the
-- generated Audio cue and Cinematic storyboard as well.
ALTER TABLE game_projects ADD COLUMN default_audio_asset_id TEXT;
ALTER TABLE game_projects ADD COLUMN default_cinematic_asset_id TEXT;
