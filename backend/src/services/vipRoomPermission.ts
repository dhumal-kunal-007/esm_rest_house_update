export const AUTHORITY_ROLES = [
  "DY_DIRECTOR", "SUPERINTENDENT", "WELFARE_ORGANISER", "OLC_REST_HOUSE_MANAGER",
] as const;

export const isVipPermissionRoom = (roomNumber: string) =>
  ["AC 22", "AC 23"].includes(roomNumber.trim().toUpperCase());

export const isAuthorityRole = (role: unknown) =>
  AUTHORITY_ROLES.some(authority => authority === role);
