-- The first company gets the new Recovery Cases module switched off; a manager can switch it on.
UPDATE "tenants" SET "modules_off" = array_append("modules_off", 'cases') WHERE "is_primary" AND NOT ('cases' = ANY("modules_off"));
