BEGIN;

UPDATE public.rooms room
SET allowed_gender = room.gender_restriction,
    updated_at = CURRENT_TIMESTAMP
FROM public.room_categories category
WHERE category.id = room.category_id
  AND UPPER(category.category_name) IN ('DM', 'DORMITORY')
  AND UPPER(COALESCE(room.gender_restriction, 'ANY')) IN ('MALE', 'FEMALE')
  AND UPPER(COALESCE(room.allowed_gender, 'ANY')) <> UPPER(room.gender_restriction);

COMMIT;
