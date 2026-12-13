BEGIN;

UPDATE public.rooms AS room
SET gender_restriction = 'MALE',
    allowed_gender = 'MALE',
    updated_at = CURRENT_TIMESTAMP
FROM public.room_categories AS category
WHERE category.id = room.category_id
  AND UPPER(TRIM(category.category_name)) = 'HALL'
  AND (room.gender_restriction IS DISTINCT FROM 'MALE'
       OR room.allowed_gender IS DISTINCT FROM 'MALE');

COMMIT;
