-- 0039_preview_annotation_actions — an owner may explicitly convert an open
-- preview annotation into a review item in Action Required.
ALTER TABLE preview_annotations ADD COLUMN action_item_id TEXT;
