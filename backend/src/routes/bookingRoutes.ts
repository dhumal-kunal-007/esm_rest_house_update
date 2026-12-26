import { invoiceGeneratedAtSql } from "../services/invoiceGeneratedAt.js";
import { BedHoldConflict, syncBedHolds, validBedSelections } from "../services/dormitoryHolds.js";
import { isAuthorityRole, isVipPermissionRoom } from "../services/vipRoomPermission.js";
import { randomUUID } from "node:crypto";
import { Router, type RequestHandler } from "express";
import type { PoolClient } from "pg";
import multer from "multer";
import { pool } from "../config/db.js";
import {
    BookingPricingInputError,
    calculateBookingPricing,
    isGuestType,
    normalizePricingAccommodationCategory,
    roomRateColumnForGuestType,
    resolveDormitoryGuestType,
    type GuestType,
} from "../services/bookingPricing.js";
import { resolveResumableBookingStep } from "../services/bookingWorkflowProgress.js";
import { BOOKING_TIME_ZONE, isBookingTime } from "../services/bookingSchedule.js";
import { childSharingRoom } from "../services/roomOccupancy.js";
import { effectiveRoomGenderRestriction, isRoomGenderAllowed } from "../services/roomGenderRestriction.js";
import {
    acknowledgeOrClaimDirectStep, isRequestId, loadDirectBookingProgress, parseReceptionistBookingIntent,
} from "../services/receptionistBookingRequests.js";
import {
    decryptBookingDocument,
    encryptBookingDocument,
    getDocumentEncryptionKey,
} from "../services/bookingDocuments.js";

const router = Router();
const guestRelationships = ["SELF", "SPOUSE", "WIFE", "CHILD", "GUEST", "SON", "DAUGHTER", "MOTHER", "FATHER", "OTHER"];
const bookingDocumentUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024,
        files: 31,
        fields: 1,
        parts: 32,
    },
});
const familyProfileDocumentUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024,
        files: 1,
        fields: 0,
    },
}).single("document");

const canManageFamilyProfiles = (
    req: { authUser?: { role: string } }
): boolean =>
    req.authUser?.role === "ADMIN" ||
    req.authUser?.role === "RECEPTIONIST";

const normalizeServiceNumber = (value: unknown): string =>
    typeof value === "string" ? value.trim().toUpperCase() : "";

const expectedStayFields = (payload: Record<string, unknown>) => {
    const times: Record<string, string> = {};
    for (const field of ["check_in_time", "expected_check_out_time"]) {
        const time = payload[field];
        if (time === undefined) continue;
        if (!isBookingTime(time)) throw new Error("Enter valid expected check-in and check-out times in HH:mm format.");
        times[field] = time;
    }
    return times;
};

const getApplicantIdentity = (member: Record<string, unknown> | undefined, requireAadhaar: boolean) => {
    const type = String(member?.applicant_type ?? "").trim().toUpperCase();
    if (type && !["EX_SERVICEMAN", "WIDOW", "SERVING", "GOVT_EMPLOYEE", "CIVILIAN"].includes(type)) {
        throw new Error("Select a valid applicant type.");
    }
    const government = type === "GOVT_EMPLOYEE";
    const serviceNumber = normalizeServiceNumber(member?.service_number);
    const rank = typeof member?.rank === "string" ? member.rank.trim() : "";
    if (government && serviceNumber) throw new Error("Government employees use Aadhaar instead of a Service / Registration No.");
    if (!government && (!serviceNumber || !rank)) throw new Error("Service / Registration No. and rank are required.");
    if (["full_name", "address"].some((field) => typeof member?.[field] !== "string" || !String(member[field]).trim()) ||
        !/^\d{10}$/.test(String(member?.mobile_number ?? ""))) {
        throw new Error("Name, a 10-digit mobile number and address are required.");
    }
    const aadhaar = String(member?.aadhaar_number ?? "").trim();
    if ((government || requireAadhaar || aadhaar) && !/^\d{12}$/.test(aadhaar)) {
        throw new Error("Booking person's Aadhaar number must contain exactly 12 digits.");
    }
    return { type, serviceNumber: government ? null : serviceNumber, rank: government ? "" : rank, aadhaar: aadhaar || null };
};

const applicantProfileMatch = `service_number = $1 OR ($1::text IS NULL AND service_number IS NULL AND aadhaar_number = $2)`;

const saveApplicantProfile = async (
    client: PoolClient, identity: ReturnType<typeof getApplicantIdentity>, member: Record<string, string>,
    document: { contentType: string; encrypted: ReturnType<typeof encryptBookingDocument> } | null,
    userId: string
) => {
    const conflict = identity.serviceNumber === null ? "(aadhaar_number) WHERE service_number IS NULL" : "(service_number)";
    const result = await client.query<{ id: string }>(`
        INSERT INTO service_member_profiles (
            service_number, rank, full_name, mobile_number, address, aadhaar_number, email,
            document_content_type, document_encrypted_content, document_iv, document_auth_tag, created_by, updated_by
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)
        ON CONFLICT ${conflict} DO UPDATE SET
            rank = EXCLUDED.rank, full_name = EXCLUDED.full_name, mobile_number = EXCLUDED.mobile_number,
            address = EXCLUDED.address,
            structured_address = CASE WHEN service_member_profiles.address = EXCLUDED.address THEN service_member_profiles.structured_address ELSE NULL END,
            aadhaar_number = COALESCE(EXCLUDED.aadhaar_number, service_member_profiles.aadhaar_number),
            email = COALESCE(EXCLUDED.email, service_member_profiles.email),
            document_content_type = COALESCE(EXCLUDED.document_content_type, service_member_profiles.document_content_type),
            document_encrypted_content = COALESCE(EXCLUDED.document_encrypted_content, service_member_profiles.document_encrypted_content),
            document_iv = COALESCE(EXCLUDED.document_iv, service_member_profiles.document_iv),
            document_auth_tag = COALESCE(EXCLUDED.document_auth_tag, service_member_profiles.document_auth_tag),
            updated_by = EXCLUDED.updated_by, updated_at = CURRENT_TIMESTAMP
        RETURNING id
    `, [identity.serviceNumber, identity.rank, member.full_name.trim(), member.mobile_number, member.address.trim(),
        identity.aadhaar, member.email?.trim() || null, document?.contentType ?? null, document?.encrypted.encryptedContent ?? null,
        document?.encrypted.iv ?? null, document?.encrypted.authTag ?? null, userId]);
    return result.rows[0].id;
};

// Optional so older clients and historical free-text addresses remain valid.
const parseStructuredAddress = (value: unknown) => {
    if (value === undefined || value === null) return null;
    if (typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid structured address");
    const input = value as Record<string, unknown>;
    const keys = ["pincode", "locality", "taluka", "district", "state", "postalRecordId"] as const;
    const result: Record<string, string> = {};
    for (const key of keys) {
        if (input[key] !== undefined && typeof input[key] !== "string") throw new Error("Invalid structured address");
        const text = String(input[key] ?? "").trim();
        if (text.length > 200) throw new Error("Invalid structured address");
        result[key] = text;
    }
    if (!/^[1-9][0-9]{5}$/.test(result.pincode)) throw new Error("Invalid PIN Code");
    return result;
};

const parseBookingFiles: RequestHandler = (req, res, next) => {
    bookingDocumentUpload.any()(req, res, (error: unknown) => {
        if (error instanceof multer.MulterError) {
            return res.status(
                error.code === "LIMIT_FILE_SIZE" ? 413 : 400
            ).json({
                success: false,
                message:
                    error.code === "LIMIT_FILE_SIZE"
                        ? "Each uploaded document must be 5 MB or smaller."
                        : "The uploaded document request exceeds the allowed limits.",
            });
        }
        if (error) {
            return next(error);
        }
        return next();
    });
};

const isSupportedDocument = (
    file: Express.Multer.File
): boolean => {
    if (file.mimetype === "application/pdf") {
        return file.buffer.subarray(0, 5).toString("ascii") === "%PDF-";
    }
    if (file.mimetype === "image/jpeg") {
        return file.buffer[0] === 0xff &&
            file.buffer[1] === 0xd8 &&
            file.buffer[2] === 0xff;
    }
    if (file.mimetype === "image/png") {
        return file.buffer.subarray(0, 8).equals(
            Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
        );
    }
    return false;
};

const resumableSteps = new Set([
    "AVAILABILITY",
    "GUEST_TYPE",
    "RATE",
    "BOOKING_CONFIRMATION",
]);

router.get("/direct/:identifier", async (req, res) => {
    const userId = req.authUser?.id;
    const { identifier } = req.params;
    if (!userId || !isRequestId(identifier)) {
        return res.status(400).json({ message: "Invalid booking request." });
    }
    try {
        const progress = await loadDirectBookingProgress(pool, userId, identifier);
        if (!progress) return res.status(404).json({ message: "Booking request not found." });
        if (!progress.id) return res.status(409).json({ message: "This booking request was removed and cannot be reused." });
        return res.json(progress);
    } catch (error) {
        console.error("Unable to load receptionist booking progress:", error);
        return res.status(503).json({ message: "Unable to check booking progress. Retry with the same request." });
    }
});

router.post("/", parseBookingFiles, async (req, res) => {
    const client = await pool.connect();
    let directTransactionOpen = false;

    try {
        const requestKey = req.get("Idempotency-Key");
        if (requestKey !== undefined) {
            if (!isRequestId(requestKey) || req.authUser?.role !== "RECEPTIONIST") {
                return res.status(400).json({ message: "Invalid receptionist booking request key." });
            }
            await client.query("BEGIN");
            directTransactionOpen = true;
            await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text, 0))", [requestKey]);
            const { rows: [existing] } = await client.query(
                `SELECT r.created_by, r.booking_id AS id, r.guest_ids, b.booking_reference
                 FROM receptionist_booking_requests r LEFT JOIN bookings b ON b.id = r.booking_id
                 WHERE r.request_key = $1`, [requestKey],
            );
            if (existing) {
                if (existing.created_by !== req.authUser.id || !existing.id) {
                    return res.status(409).json({ message: "This booking request key is unavailable." });
                }
                return res.json({
                    success: true,
                    booking: { id: existing.id, booking_reference: existing.booking_reference },
                    guests: existing.guest_ids.map((id: string) => ({ id })),
                    replayed: true,
                });
            }
        }
        let requestBody: Record<string, any> = req.body;
        const uploadedFiles = Array.isArray(req.files)
            ? req.files as Express.Multer.File[]
            : [];
        if (
            typeof req.headers["content-type"] === "string" &&
            req.headers["content-type"].startsWith("multipart/form-data")
        ) {
            if (typeof req.body.booking_payload !== "string") {
                return res.status(400).json({
                    success: false,
                    message: "Multipart booking data is missing.",
                });
            }
            try {
                requestBody = JSON.parse(req.body.booking_payload);
                if (
                    !requestBody ||
                    typeof requestBody !== "object" ||
                    Array.isArray(requestBody)
                ) {
                    return res.status(400).json({
                        success: false,
                        message: "Multipart booking data must be a JSON object.",
                    });
                }
            } catch {
                return res.status(400).json({
                    success: false,
                    message: "Multipart booking data is invalid JSON.",
                });
            }
        }
        if (req.authUser?.id) {
            requestBody.created_by = req.authUser.id;
        }
        const {
            booking_type,
            check_in_date,
            expected_check_out_date,
            number_of_guests,
            purpose_of_visit,
            special_requirements,
            is_emergency,
            created_by,
            service_member,
            guests,
        } = requestBody;

        let stayTimes;
        try { stayTimes = expectedStayFields(requestBody); }
        catch (error) { return res.status(400).json({ success: false, message: (error as Error).message }); }
        const directIntent = requestKey === undefined ? null : parseReceptionistBookingIntent(
            requestBody.direct_booking_intent, Array.isArray(guests) ? guests.length : 0,
        );
        if (requestKey !== undefined && !directIntent) {
            return res.status(400).json({ message: "Invalid receptionist booking selections." });
        }

        let structuredAddress;
        try { structuredAddress = parseStructuredAddress(service_member?.structured_address); }
        catch { return res.status(400).json({ success: false, message: "Invalid structured address or PIN Code." }); }

        /* =========================================
           BASIC BOOKING VALIDATION
        ========================================= */

        if (
            !booking_type ||
            !check_in_date ||
            !expected_check_out_date ||
            !created_by
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Booking type, check-in date, check-out date and created_by are required",
            });
        }

        if (
            !["CURRENT", "ADVANCE"].includes(
                booking_type
            )
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Booking type must be CURRENT or ADVANCE",
            });
        }

        const guestCount =
            Number(number_of_guests || 1);

        if (
            !Number.isInteger(guestCount) ||
            guestCount <= 0 || guestCount > 30
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Number of guests must be between 1 and 30.",
            });
        }

        /* =========================================
           GUEST VALIDATION
        ========================================= */

        if (
            !Array.isArray(guests) ||
            guests.length !== guestCount
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Guest details must be provided for every guest",
            });
        }

        if (
            guests.filter(
                (guest: { relationship?: string }) =>
                    String(guest?.relationship ?? "").trim().toUpperCase() === "SELF"
            ).length > 1
        ) {
            return res.status(400).json({
                success: false,
                message: "Only one occupant can be marked as SELF for a booking person.",
            });
        }

        for (let index = 0; index < guests.length; index++) {
            const age = guests[index]?.age;
            if (
                age !== undefined &&
                age !== null &&
                (!Number.isInteger(Number(age)) || Number(age) < 0 || Number(age) > 130)
            ) {
                return res.status(400).json({
                    success: false,
                    message: `Guest ${index + 1}: age must be a whole number between 0 and 130.`,
                });
            }
        }

        let applicant;
        try { applicant = getApplicantIdentity(service_member, true); }
        catch (error) { return res.status(400).json({ success: false, message: (error as Error).message }); }

        const familyProfileIds = guests
            .map((guest: { family_profile_id?: unknown }) =>
                typeof guest?.family_profile_id === "string"
                    ? guest.family_profile_id
                    : null
            )
            .filter((profileId: string | null): profileId is string => profileId !== null);
        if (
            familyProfileIds.some(
                (profileId: string) =>
                    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
                        .test(profileId)
            )
        ) {
            return res.status(400).json({
                success: false,
                message: "A selected saved guest profile ID is invalid.",
            });
        }
        if (familyProfileIds.length > 0 && !canManageFamilyProfiles(req)) {
            return res.status(403).json({
                success: false,
                message: "Only an ADMIN or Receptionist can reuse saved family profiles.",
            });
        }

        const savedMemberResult = await pool.query(
            `
            SELECT id, document_content_type IS NOT NULL AS has_document
            FROM service_member_profiles
            WHERE ${applicantProfileMatch}
            `,
            [applicant.serviceNumber, applicant.aadhaar]
        );
        const savedMember = savedMemberResult.rows[0] ?? null;
        const savedProfilesResult = familyProfileIds.length > 0 && savedMember
            ? await pool.query(
                `
                SELECT id, document_content_type IS NOT NULL AS has_document
                FROM service_member_guest_profiles
                WHERE service_member_id = $1
                  AND id = ANY($2::UUID[])
                `,
                [savedMember.id, familyProfileIds]
            )
            : { rows: [] as Array<{ id: string; has_document: boolean }> };
        const savedProfileIds = new Set(
            savedProfilesResult.rows.map((row) => String(row.id))
        );
        const savedProfileDocumentIds = new Set(
            savedProfilesResult.rows
                .filter((row) => row.has_document)
                .map((row) => String(row.id))
        );

        if (
            familyProfileIds.length !== new Set(familyProfileIds).size ||
            familyProfileIds.some((profileId: string) => !savedProfileIds.has(profileId))
        ) {
            return res.status(400).json({
                success: false,
                message: "A selected saved guest profile is unavailable for this Service Number.",
            });
        }

        for (
            let index = 0;
            index < guests.length;
            index++
        ) {

            const guest =
                guests[index];

            if (
                !guest ||
                !guest.name ||
                !String(
                    guest.name
                ).trim()
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        `Guest ${index + 1}: name is required`,
                });
            }

            if (!["MALE", "FEMALE", "CHILD", "GUEST"].includes(
                String(guest.gender ?? "").trim().toUpperCase()
            )) {
                return res.status(400).json({
                    success: false,
                    message: `Guest ${index + 1}: select Male, Female, Child, or Guest.`,
                });
            }

            if (
                ["CHILD", "GUEST"].includes(String(guest.gender).trim().toUpperCase()) &&
                !["MALE", "FEMALE"].includes(String(guest.actualGender ?? "").trim().toUpperCase())
            ) {
                return res.status(400).json({
                    success: false,
                    message: `Guest ${index + 1}: actual gender is required for room eligibility.`,
                });
            }

            if (
                !guestRelationships.includes(
                    String(guest.relationship ?? "").trim().toUpperCase()
                )
            ) {
                return res.status(400).json({
                    success: false,
                    message: `Guest ${index + 1}: a valid relationship is required.`,
                });
            }

            if (!/^\d{10}$/.test(String(guest.mobile ?? ""))) {
                return res.status(400).json({
                    success: false,
                    message: `Guest ${index + 1}: mobile number must contain exactly 10 digits.`,
                });
            }

            if (!/^\d{12}$/.test(String(guest.aadhaar ?? ""))) {
                return res.status(400).json({
                    success: false,
                    message: `Guest ${index + 1}: Aadhaar number must contain exactly 12 digits.`,
                });
            }

            if (String(guest.relationship).trim().toUpperCase() !== "SELF") {
                const allowedRelationshipProofTypes = [
                    "DEPARTMENT CARD",
                    "AADHAAR CARD",
                    "PAN CARD",
                    "DEPENDENT CARD",
                    "WIDOW CARD",
                    "CANTEEN CARD",
                    "ECHS CARD",
                ];
                const relationshipProofType = String(
                    guest.relationshipProofType ?? ""
                ).trim().toUpperCase();

                if (
                    !allowedRelationshipProofTypes.includes(relationshipProofType) ||
                    typeof guest.relationshipProofNumber !== "string" ||
                    !guest.relationshipProofNumber.trim()
                ) {
                    return res.status(400).json({
                        success: false,
                        message: `Guest ${index + 1}: select a valid relationship proof type and enter its number.`,
                    });
                }
            }

        }

        const seenDocumentFields = new Set<string>();
        for (const file of uploadedFiles) {
            const guestDocumentMatch =
                /^occupant_document_(\d+)$/.exec(file.fieldname);
            const isBookingPersonDocument =
                file.fieldname === "booking_person_document";
            if (
                !isBookingPersonDocument &&
                (!guestDocumentMatch ||
                    Number(guestDocumentMatch[1]) >= guestCount)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "An uploaded document is not associated with a valid booking person or occupant.",
                });
            }
            if (seenDocumentFields.has(file.fieldname)) {
                return res.status(400).json({
                    success: false,
                    message: "Only one document may be uploaded for each person.",
                });
            }
            if (!isSupportedDocument(file)) {
                return res.status(400).json({
                    success: false,
                    message: "Documents must be valid PDF, JPEG, or PNG files.",
                });
            }
            seenDocumentFields.add(file.fieldname);
        }

        const requiredDocumentFields = [
            ...(seenDocumentFields.has("booking_person_document") ||
                savedMember?.has_document
                ? []
                : ["booking_person_document"]),
            ...guests.flatMap((guest: { family_profile_id?: string }, index: number) => {
                const field = `occupant_document_${index}`;
                return seenDocumentFields.has(field) ||
                    (guest.family_profile_id &&
                        savedProfileDocumentIds.has(guest.family_profile_id))
                    ? []
                    : [field];
            }),
        ];
        const missingDocument = requiredDocumentFields[0];
        if (missingDocument) {
            return res.status(400).json({
                success: false,
                message:
                    missingDocument === "booking_person_document"
                        ? "A document for the booking person is required."
                        : "A document is required for every occupant.",
            });
        }

        let documentKey: Buffer;
        try {
            documentKey = getDocumentEncryptionKey();
        } catch (error) {
            return res.status(503).json({
                success: false,
                message:
                    error instanceof Error
                        ? error.message
                        : "Secure document storage is not configured.",
            });
        }

        /* =========================================
           DATE VALIDATION

           CURRENT:
           - Check-in must be TODAY.
           - Check-out may be the same date as check-in.

           ADVANCE:
           - Check-in must be AFTER TODAY.
           - Check-out may be the same date as check-in.

           Dates are handled as YYYY-MM-DD strings
           to avoid browser/server timezone problems.
        ========================================= */

        const normalizeDate =
            (value: unknown): string | null => {

                if (
                    typeof value !== "string"
                ) {
                    return null;
                }

                const trimmed =
                    value.trim();

                if (
                    !/^\d{4}-\d{2}-\d{2}$/.test(
                        trimmed
                    )
                ) {
                    return null;
                }

                return trimmed;
            };


        const checkInDate =
            normalizeDate(
                check_in_date
            );

        const checkOutDate =
            normalizeDate(
                expected_check_out_date
            );


        /* =========================================
           VALIDATE DATE FORMAT
        ========================================= */

        if (
            !checkInDate ||
            !checkOutDate
        ) {

            return res.status(400).json({
                success: false,
                message:
                    "Check-in and check-out dates must be in YYYY-MM-DD format",
            });

        }


        /* =========================================
           GET DATABASE CURRENT DATE

           Use the rest house's local date for booking rules.
        ========================================= */

        const todayResult =
            await client.query(
                `
                SELECT
                    (CURRENT_TIMESTAMP AT TIME ZONE '${BOOKING_TIME_ZONE}')::DATE::TEXT AS today
                `
            );


        const today =
            todayResult.rows[0].today;


        /* =========================================
           CHECK-OUT CANNOT BE BEFORE CHECK-IN
        ========================================= */

        if (
            checkOutDate <
            checkInDate
        ) {

            return res.status(400).json({
                success: false,
                message:
                    "Expected check-out date cannot be before check-in date",
            });

        }


        /* =========================================
           CURRENT BOOKING RULE

           CURRENT means the stay starts TODAY.
        ========================================= */

        if (
            booking_type === "CURRENT" &&
            checkInDate !== today
        ) {

            return res.status(400).json({
                success: false,
                message:
                    `CURRENT booking must have today's check-in date (${today}).`,
            });

        }


        /* =========================================
           ADVANCE BOOKING RULE

           ADVANCE can start today or on a later date.
        ========================================= */

        if (
            booking_type === "ADVANCE" &&
            checkInDate < today
        ) {

            return res.status(400).json({
                success: false,
                message:
                    `ADVANCE booking must start on or after today (${today}).`,
            });

        }


        /* =========================================
           VERIFY CREATING USER
        ========================================= */

        const userResult =
            await client.query(
                `
                SELECT
                    id,
                    is_active
                FROM users
                WHERE id = $1
                `,
                [created_by]
            );

        if (
            userResult.rows.length === 0
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Creating user does not exist",
            });
        }

        if (
            !userResult.rows[0].is_active
        ) {
            return res.status(403).json({
                success: false,
                message:
                    "Creating user is inactive",
            });
        }

        /* =========================================
           START TRANSACTION
        ========================================= */

        if (requestKey === undefined) await client.query("BEGIN");

        /* =========================================
           GENERATE BOOKING REFERENCE
        ========================================= */

        const bookingReference = `DRAFT-${randomUUID().replaceAll("-", "").slice(0, 24)}`;

        /* =========================================
           CREATE BOOKING
        ========================================= */

        let vipPermission: { room_id: string; authority_role: string } | undefined;
        if (directIntent) {
            const roomIds = [...new Set(directIntent.selections.map(selection => selection.roomId.toLowerCase()))];
            const { rows: selectedRooms } = await client.query(
                "SELECT id, room_number FROM rooms WHERE id = ANY($1::uuid[])",
                [roomIds],
            );
            const vipRoom = selectedRooms.find(room => isVipPermissionRoom(room.room_number));
            const authority = directIntent.permissionTakenFrom;
            if (vipRoom && (roomIds.length !== 1 || typeof authority !== "string" || !isAuthorityRole(authority)
                || !(await client.query("SELECT 1 FROM roles WHERE role_name = $1", [authority])).rowCount)) {
                await client.query("ROLLBACK");
                return res.status(400).json({ message: "Select a valid Permission Taken From authority for AC 22 or AC 23." });
            }
            if (!vipRoom && authority !== undefined) {
                await client.query("ROLLBACK");
                return res.status(400).json({ message: "Authority permission applies only to AC 22 and AC 23." });
            }
            if (vipRoom && typeof authority === "string") {
                vipPermission = { room_id: vipRoom.id, authority_role: authority };
            }
        }

        const bookingResult =
            await client.query(
                `
                INSERT INTO bookings (
                    booking_reference,
                    booking_type,
                    booking_date,
                    check_in_date,
                    expected_check_out_date,
                    number_of_guests,
                    booking_status,
                    approval_status,
                    purpose_of_visit,
                    special_requirements,
                    is_emergency,
                    created_by
                )
                VALUES (
                    $1,
                    $2,
                    CURRENT_DATE,
                    $3,
                    $4,
                    $5,
                    'PENDING_APPROVAL',
                    'PENDING',
                    $6,
                    $7,
                    $8,
                    $9
                )
                RETURNING
                    id,
                    booking_reference,
                    booking_type,
                    booking_date,
                    check_in_date,
                    expected_check_out_date,
                    number_of_guests,
                    booking_status,
                    approval_status,
                    purpose_of_visit,
                    special_requirements,
                    is_emergency,
                    created_by,
                    created_at;
                `,
                [
                    bookingReference,
                    booking_type,
                    checkInDate,
                    checkOutDate,
                    guestCount,
                    purpose_of_visit ||
                        null,
                    special_requirements ||
                        null,
                    Boolean(
                        is_emergency
                    ),
                    created_by,
                ]
            );

        const booking =
            bookingResult.rows[0];

        await client.query(
            `
            INSERT INTO booking_workflow_progress (
                booking_id,
                current_step,
                progress_data,
                updated_by
            )
            VALUES ($1, 'AVAILABILITY', $2::JSONB, $3)
            `,
            [booking.id, JSON.stringify(vipPermission ? { ...stayTimes, vip_permission: vipPermission } : stayTimes), req.authUser?.id ?? created_by]
        );

        await client.query(
                `
                INSERT INTO booking_service_members (
                    booking_id,
                    service_number,
                    rank,
                    full_name,
                    mobile_number,
                    address,
                    identity_number,
                    aadhaar_number,
                    applicant_type,
                    email
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                `,
                [
                    booking.id,
                    applicant.serviceNumber,
                    applicant.rank,
                    service_member.full_name.trim(),
                    service_member.mobile_number,
                    service_member.address.trim(),
                    null,
                    applicant.aadhaar,
                    applicant.type || null,
                    service_member.email || null,
                ]
            );

        const bookingPersonFile = uploadedFiles.find(
            (file) => file.fieldname === "booking_person_document"
        );
        const encryptedBookingPersonDocument = bookingPersonFile
            ? encryptBookingDocument(bookingPersonFile.buffer, documentKey)
            : null;
        const familyMemberId = await saveApplicantProfile(client, applicant, service_member,
            bookingPersonFile && encryptedBookingPersonDocument
                ? { contentType: bookingPersonFile.mimetype, encrypted: encryptedBookingPersonDocument } : null,
            req.authUser?.id ?? created_by);

        if (structuredAddress) {
            await client.query("UPDATE booking_service_members SET structured_address = $2::jsonb WHERE booking_id = $1", [booking.id, JSON.stringify(structuredAddress)]);
            await client.query("UPDATE service_member_profiles SET structured_address = $2::jsonb WHERE id = $1", [familyMemberId, JSON.stringify(structuredAddress)]);
        }

        /* =========================================
           CREATE GUESTS + BOOKING_GUESTS
        ========================================= */

        const savedGuests = [];

        for (
            let index = 0;
            index < guests.length;
            index++
        ) {

            const guest =
                guests[index];

            /* =============================
               INSERT GUEST
            ============================== */

            const guestResult =
                await client.query(
                    `
                    INSERT INTO guests (
                        guest_name,
                        gender,
                        guest_category,
                        date_of_birth,
                        mobile_number,
                        email,
                        address,
                        identity_type,
                        identity_number,
                        designation,
                        department,
                        organization,
                        emergency_contact_name,
                        emergency_contact_number,
                        rank,
                        relationship,
                        identity_proof_type,
                        identity_proof_number,
                        relationship_proof_type,
                        relationship_proof_number,
                        aadhaar_number,
                        age
                    )
                    VALUES (
                        $1,
                        $2,
                        $3,
                        $4,
                        $5,
                        $6,
                        $7,
                        $8,
                        $9,
                        $10,
                        $11,
                        $12,
                        $13,
                        $14,
                        $15,
                        $16,
                        $17,
                        $18,
                        $19,
                        $20,
                        $21,
                        $22
                    )
                    RETURNING id;
                    `,
                    [
                        guest.name ||
                            null,

                        ["CHILD", "GUEST"].includes(String(guest.gender ?? "").toUpperCase())
                            ? String(guest.actualGender).toUpperCase()
                            : String(guest.gender).toUpperCase(),

                        String(guest.gender).toUpperCase(),

                        guest.dateOfBirth ||
                            null,

                        guest.mobile ||
                            null,

                        guest.email ||
                            null,

                        guest.address ||
                            null,

                        guest.identityProof ||
                            null,

                        guest.identityNo ||
                            null,

                        guest.designation ||
                            null,

                        guest.department ||
                            null,

                        guest.organization ||
                            null,

                        guest.emergencyContactName ||
                            null,

                        guest.emergencyContactNumber ||
                            null,

                        guest.rank ||
                            null,

                        guest.relationship ||
                            null,

                        null,

                        null,

                        guest.relationshipProofType ||
                            null,

                        guest.relationshipProofNumber ||
                            null,

                        guest.aadhaar,
                        guest.age == null ? null : Number(guest.age),
                    ]
                );

            const savedGuest =
                guestResult.rows[0];

            /* =============================
               LINK GUEST TO BOOKING
            ============================== */

            await client.query(
                `
                INSERT INTO booking_guests (
                    booking_id,
                    guest_id,
                    is_primary_guest
                )
                VALUES (
                    $1,
                    $2,
                    $3
                );
                `,
                [
                    booking.id,
                    savedGuest.id,
                    index === 0,
                ]
            );

            savedGuests.push(
                savedGuest
            );

        }

        if (bookingPersonFile) {
            await client.query(
                `
                INSERT INTO booking_documents (
                    id, booking_id, guest_id, person_type, content_type,
                    encrypted_content, iv, auth_tag, uploaded_by
                )
                VALUES ($1, $2, NULL, 'BOOKING_PERSON', $3, $4, $5, $6, $7)
                `,
                [
                    randomUUID(),
                    booking.id,
                    bookingPersonFile.mimetype,
                    encryptedBookingPersonDocument!.encryptedContent,
                    encryptedBookingPersonDocument!.iv,
                    encryptedBookingPersonDocument!.authTag,
                    req.authUser?.id ?? created_by,
                ]
            );
        } else {
            await client.query(
                `
                INSERT INTO booking_documents (
                    id, booking_id, guest_id, person_type, content_type,
                    encrypted_content, iv, auth_tag, uploaded_by
                )
                SELECT
                    $1, $2, NULL, 'BOOKING_PERSON', document_content_type,
                    document_encrypted_content, document_iv, document_auth_tag, $3
                FROM service_member_profiles
                WHERE id = $4
                  AND document_content_type IS NOT NULL
                `,
                [
                    randomUUID(),
                    booking.id,
                    req.authUser?.id ?? created_by,
                    familyMemberId,
                ]
            );
        }

        for (let index = 0; index < guests.length; index++) {
            const guest = guests[index];
            const familyProfileId =
                typeof guest.family_profile_id === "string"
                    ? guest.family_profile_id
                    : null;
            const guestFile = uploadedFiles.find(
                (file) => file.fieldname === `occupant_document_${index}`
            );
            const encryptedGuestDocument = guestFile
                ? encryptBookingDocument(guestFile.buffer, documentKey)
                : null;
            const actualGender = ["CHILD", "GUEST"].includes(
                String(guest.gender).trim().toUpperCase()
            )
                ? String(guest.actualGender).trim().toUpperCase()
                : String(guest.gender).trim().toUpperCase();
            const identityKey = `AADHAAR:${String(guest.aadhaar).trim()}`;

            let familyGuestResult;
            if (familyProfileId) {
                familyGuestResult = await client.query(
                    `
                    UPDATE service_member_guest_profiles
                    SET
                        identity_key = $3,
                        guest_name = $4,
                        gender = $5,
                        guest_category = $6,
                        relationship = $7,
                        mobile_number = $8,
                        address = $9,
                        aadhaar_number = $10,
                        relationship_proof_type = $11,
                        relationship_proof_number = $12,
                        document_content_type = COALESCE($13, document_content_type),
                        document_encrypted_content = COALESCE($14, document_encrypted_content),
                        document_iv = COALESCE($15, document_iv),
                        document_auth_tag = COALESCE($16, document_auth_tag),
                        updated_by = $17,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = $1
                      AND service_member_id = $2
                    RETURNING id
                    `,
                    [
                        familyProfileId,
                        familyMemberId,
                        identityKey,
                        String(guest.name).trim(),
                        actualGender,
                        String(guest.gender).trim().toUpperCase(),
                        String(guest.relationship).trim().toUpperCase(),
                        guest.mobile,
                        guest.address || null,
                        String(guest.aadhaar).trim(),
                        guest.relationshipProofType || null,
                        guest.relationshipProofNumber || null,
                        guestFile?.mimetype ?? null,
                        encryptedGuestDocument?.encryptedContent ?? null,
                        encryptedGuestDocument?.iv ?? null,
                        encryptedGuestDocument?.authTag ?? null,
                        req.authUser?.id ?? created_by,
                    ]
                );
            } else {
                familyGuestResult = await client.query(
                    `
                    INSERT INTO service_member_guest_profiles (
                        service_member_id, identity_key, guest_name, gender,
                        guest_category, relationship, mobile_number, address,
                        aadhaar_number, relationship_proof_type,
                        relationship_proof_number, document_content_type,
                        document_encrypted_content, document_iv, document_auth_tag,
                        created_by, updated_by
                    )
                    VALUES (
                        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
                        $12, $13, $14, $15, $16, $16
                    )
                    ON CONFLICT (service_member_id, identity_key)
                    DO UPDATE SET
                        guest_name = EXCLUDED.guest_name,
                        gender = EXCLUDED.gender,
                        guest_category = EXCLUDED.guest_category,
                        relationship = EXCLUDED.relationship,
                        mobile_number = EXCLUDED.mobile_number,
                        address = EXCLUDED.address,
                        aadhaar_number = EXCLUDED.aadhaar_number,
                        relationship_proof_type = EXCLUDED.relationship_proof_type,
                        relationship_proof_number = EXCLUDED.relationship_proof_number,
                        document_content_type = COALESCE(
                            EXCLUDED.document_content_type,
                            service_member_guest_profiles.document_content_type
                        ),
                        document_encrypted_content = COALESCE(
                            EXCLUDED.document_encrypted_content,
                            service_member_guest_profiles.document_encrypted_content
                        ),
                        document_iv = COALESCE(
                            EXCLUDED.document_iv,
                            service_member_guest_profiles.document_iv
                        ),
                        document_auth_tag = COALESCE(
                            EXCLUDED.document_auth_tag,
                            service_member_guest_profiles.document_auth_tag
                        ),
                        updated_by = EXCLUDED.updated_by,
                        updated_at = CURRENT_TIMESTAMP
                    RETURNING id
                    `,
                    [
                        familyMemberId,
                        identityKey,
                        String(guest.name).trim(),
                        actualGender,
                        String(guest.gender).trim().toUpperCase(),
                        String(guest.relationship).trim().toUpperCase(),
                        guest.mobile,
                        guest.address || null,
                        String(guest.aadhaar).trim(),
                        guest.relationshipProofType || null,
                        guest.relationshipProofNumber || null,
                        guestFile?.mimetype ?? null,
                        encryptedGuestDocument?.encryptedContent ?? null,
                        encryptedGuestDocument?.iv ?? null,
                        encryptedGuestDocument?.authTag ?? null,
                        req.authUser?.id ?? created_by,
                    ]
                );
            }

            const savedFamilyGuestId = familyGuestResult.rows[0]?.id;
            if (!savedFamilyGuestId) {
                throw new Error(
                    "The saved guest profile does not belong to this Service Number."
                );
            }

            if (guestFile) {
                await client.query(
                    `
                    INSERT INTO booking_documents (
                        id,
                        booking_id,
                        guest_id,
                        person_type,
                        content_type,
                        encrypted_content,
                        iv,
                        auth_tag,
                        uploaded_by
                    )
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                    `,
                    [
                        randomUUID(),
                        booking.id,
                        savedGuests[index].id,
                        "OCCUPANT",
                        guestFile.mimetype,
                        encryptedGuestDocument!.encryptedContent,
                        encryptedGuestDocument!.iv,
                        encryptedGuestDocument!.authTag,
                        req.authUser?.id ?? created_by,
                    ]
                );
            } else {
                await client.query(
                    `
                    INSERT INTO booking_documents (
                        id, booking_id, guest_id, person_type, content_type,
                        encrypted_content, iv, auth_tag, uploaded_by
                    )
                    SELECT
                        $1, $2, $3, 'OCCUPANT', document_content_type,
                        document_encrypted_content, document_iv, document_auth_tag, $4
                    FROM service_member_guest_profiles
                    WHERE id = $5
                      AND document_content_type IS NOT NULL
                    `,
                    [
                        randomUUID(),
                        booking.id,
                        savedGuests[index].id,
                        req.authUser?.id ?? created_by,
                        savedFamilyGuestId,
                    ]
                );
            }
        }

        /* =========================================
           COMMIT
        ========================================= */

        if (requestKey !== undefined) {
            if (directIntent?.selections.some(s => s.bedId !== null)) {
                const holdId = requestBody.bed_hold_id;
                const selections = directIntent.selections;
                if (!validBedSelections(selections) || (holdId !== undefined && !isRequestId(holdId))) {
                    throw new BedHoldConflict("Select a different bed for each guest.");
                }
                await syncBedHolds(client, created_by, holdId ?? requestKey, selections, checkInDate, checkOutDate, {
                    bookingId: booking.id, requireHold: holdId !== undefined,
                    genders: guests.map((guest: { gender: string }) => guest.gender),
                });
            }
            await client.query(
                `INSERT INTO receptionist_booking_requests (request_key, booking_id, created_by, intent, guest_ids)
                 VALUES ($1, $2, $3, $4, $5)`,
                [requestKey, booking.id, created_by, directIntent, savedGuests.map((guest) => guest.id)],
            );
        }
        await client.query(
            "COMMIT"
        );
        directTransactionOpen = false;

        return res.status(201).json({
            success: true,

            message:
                "Booking and guest details saved successfully",

            booking,

            guests:
                savedGuests,
        });

    } catch (error) {

        await client.query(
            "ROLLBACK"
        );

        directTransactionOpen = false;
        if (error instanceof BedHoldConflict) {
            return res.status(409).json({ message: error.message, unavailable: error.bedIds });
        }
        console.error(
            "Booking creation error:",
            error
        );

        const postgresErrorCode =
            typeof error === "object" &&
            error !== null &&
            "code" in error &&
            typeof error.code === "string"
                ? error.code
                : null;
        if (
            postgresErrorCode === "42P01" ||
            postgresErrorCode === "42703"
        ) {
            return res.status(503).json({
                success: false,
                message:
                    "The database is missing required booking or document updates. Ask the administrator to apply the related SQL migrations, then try again.",
            });
        }
        if (postgresErrorCode === "23505") {
            return res.status(409).json({
                success: false,
                message: "A saved guest under this Service Number already uses that Aadhaar number.",
            });
        }

        return res.status(500).json({
            success: false,
            message:
                "Unable to create booking",
        });

    } finally {

        // A keyed create opens its transaction before validation so replays can
        // return the saved booking. Release the lock on every early return.
        try {
            if (directTransactionOpen) await client.query("ROLLBACK");
        } finally {
            client.release();
        }

    }
});

router.put("/:bookingId", parseBookingFiles, async (req, res) => {
    const userId = req.authUser?.id;
    if (!userId) {
        return res.status(401).json({
            success: false,
            message: "Authentication is required.",
        });
    }

    let requestBody: Record<string, any> = req.body;
    const uploadedFiles = Array.isArray(req.files)
        ? req.files as Express.Multer.File[]
        : [];
    if (
        typeof req.headers["content-type"] === "string" &&
        req.headers["content-type"].startsWith("multipart/form-data")
    ) {
        if (typeof req.body.booking_payload !== "string") {
            return res.status(400).json({
                success: false,
                message: "Multipart booking data is missing.",
            });
        }
        try {
            requestBody = JSON.parse(req.body.booking_payload);
        } catch {
            return res.status(400).json({
                success: false,
                message: "Multipart booking data is invalid JSON.",
            });
        }
    }
    if (
        !requestBody ||
        typeof requestBody !== "object" ||
        Array.isArray(requestBody)
    ) {
        return res.status(400).json({
            success: false,
            message: "Booking data must be a JSON object.",
        });
    }

    const {
        booking_type,
        check_in_date: checkInDate,
        expected_check_out_date: checkOutDate,
        number_of_guests: guestCountValue,
        service_member: serviceMember,
        guests,
    } = requestBody;
    const guestCount = Number(guestCountValue);

    let stayTimes;
    try { stayTimes = expectedStayFields(requestBody); }
    catch (error) { return res.status(400).json({ success: false, message: (error as Error).message }); }

    let structuredAddress;
    try { structuredAddress = parseStructuredAddress(serviceMember?.structured_address); }
    catch { return res.status(400).json({ success: false, message: "Invalid structured address or PIN Code." }); }

    if (
        !["CURRENT", "ADVANCE"].includes(booking_type) ||
        typeof checkInDate !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(checkInDate) ||
        typeof checkOutDate !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(checkOutDate) ||
        checkOutDate < checkInDate ||
        !Number.isInteger(guestCount) ||
        guestCount < 1 ||
        guestCount > 30 ||
        !Array.isArray(guests) ||
        guests.length !== guestCount ||
        !serviceMember ||
        typeof serviceMember !== "object"
    ) {
        return res.status(400).json({
            success: false,
            message: "The booking details are incomplete or invalid.",
        });
    }

    let applicant;
    try { applicant = getApplicantIdentity(serviceMember, false); }
    catch (error) { return res.status(400).json({ success: false, message: (error as Error).message }); }

    const guestIds = guests
        .map((guest: Record<string, unknown>) =>
            typeof guest?.id === "string" && guest.id ? guest.id : null
        )
        .filter((id: string | null): id is string => id !== null);
    if (new Set(guestIds).size !== guestIds.length) {
        return res.status(400).json({
            success: false,
            message: "A guest cannot be included more than once.",
        });
    }

    for (let index = 0; index < guests.length; index++) {
        const guest = guests[index];
        if (
            !guest ||
            typeof guest.name !== "string" ||
            !guest.name.trim() ||
            !["MALE", "FEMALE", "CHILD", "GUEST"].includes(String(guest.gender).toUpperCase()) ||
            (["CHILD", "GUEST"].includes(String(guest.gender).toUpperCase()) &&
                !["MALE", "FEMALE"].includes(String(guest.actualGender ?? "").toUpperCase())) ||
            !guestRelationships.includes(String(guest.relationship).toUpperCase()) ||
            !/^\d{10}$/.test(String(guest.mobile ?? "")) ||
            (guest.aadhaar && !/^\d{12}$/.test(String(guest.aadhaar))) ||
            (!guest.id && !/^\d{12}$/.test(String(guest.aadhaar ?? "")))
        ) {
            return res.status(400).json({
                success: false,
                message: `Guest ${index + 1}: required information is invalid.`,
            });
        }

        if (
            String(guest.relationship).toUpperCase() !== "SELF" &&
            (
                typeof guest.relationshipProofType !== "string" ||
                !guest.relationshipProofType.trim() ||
                typeof guest.relationshipProofNumber !== "string" ||
                !guest.relationshipProofNumber.trim()
            )
        ) {
            return res.status(400).json({
                success: false,
                message: `Guest ${index + 1}: relationship proof details are required.`,
            });
        }
    }

    const client = await pool.connect();
    try {
        await client.query("BEGIN");

        const familyProfileIds = guests
            .map((guest: { family_profile_id?: unknown }) =>
                typeof guest?.family_profile_id === "string"
                    ? guest.family_profile_id
                    : null
            )
            .filter((profileId: string | null): profileId is string => profileId !== null);
        if (
            familyProfileIds.some(
                (profileId: string) =>
                    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
                        .test(profileId)
            )
        ) {
            await client.query("ROLLBACK");
            return res.status(400).json({
                success: false,
                message: "A selected saved guest profile ID is invalid.",
            });
        }
        if (familyProfileIds.length > 0 && !canManageFamilyProfiles(req)) {
            await client.query("ROLLBACK");
            return res.status(403).json({
                success: false,
                message: "Only an ADMIN or Receptionist can reuse saved family profiles.",
            });
        }
        const savedMemberResult = await client.query(
            `
            SELECT id
            FROM service_member_profiles
            WHERE ${applicantProfileMatch}
            `,
            [applicant.serviceNumber, applicant.aadhaar]
        );
        const savedMemberId = savedMemberResult.rows[0]?.id ?? null;
        const savedProfilesResult = familyProfileIds.length > 0 && savedMemberId
            ? await client.query(
                `
                SELECT id
                FROM service_member_guest_profiles
                WHERE service_member_id = $1
                  AND id = ANY($2::UUID[])
                `,
                [savedMemberId, familyProfileIds]
            )
            : { rows: [] as Array<{ id: string }> };
        const savedProfileIds = new Set(
            savedProfilesResult.rows.map((row) => String(row.id))
        );
        if (
            familyProfileIds.length !== new Set(familyProfileIds).size ||
            familyProfileIds.some((profileId: string) => !savedProfileIds.has(profileId))
        ) {
            await client.query("ROLLBACK");
            return res.status(400).json({
                success: false,
                message: "A selected saved guest profile is unavailable for this Service Number.",
            });
        }

        const bookingResult = await client.query(
            `
            SELECT
                id,
                booking_reference,
                booking_type,
                check_in_date::TEXT AS check_in_date,
                expected_check_out_date::TEXT AS check_out_date,
                number_of_guests,
                created_by,
                booking_status,
                approval_status
            FROM bookings
            WHERE id = $1
            FOR UPDATE
            `,
            [req.params.bookingId]
        );
        if (bookingResult.rowCount === 0) {
            await client.query("ROLLBACK");
            return res.status(404).json({
                success: false,
                message: "Booking was not found.",
            });
        }

        const booking = bookingResult.rows[0];
        if (
            booking.created_by !== userId &&
            req.authUser?.role !== "ADMIN"
        ) {
            await client.query("ROLLBACK");
            return res.status(403).json({
                success: false,
                message: "Only the booking creator or an ADMIN can update this booking.",
            });
        }
        if (
            booking.booking_status !== "PENDING_APPROVAL" ||
            !["PENDING", "APPROVED"].includes(booking.approval_status)
        ) {
            await client.query("ROLLBACK");
            return res.status(409).json({
                success: false,
                message: "Booking details cannot be changed at this workflow stage.",
            });
        }

        const todayResult = await client.query(
            `SELECT (CURRENT_TIMESTAMP AT TIME ZONE '${BOOKING_TIME_ZONE}')::DATE::TEXT AS today`
        );
        const today = todayResult.rows[0].today;
        if (
            (booking_type === "CURRENT" && checkInDate !== today) ||
            (booking_type === "ADVANCE" && checkInDate < today)
        ) {
            await client.query("ROLLBACK");
            return res.status(400).json({
                success: false,
                message: booking_type === "CURRENT"
                    ? `CURRENT booking must have today's check-in date (${today}).`
                    : `ADVANCE booking must start on or after today (${today}).`,
            });
        }

        const operationalRecords = await client.query(
            `
            SELECT EXISTS (
                SELECT 1 FROM payments WHERE booking_id = $1
            ) OR EXISTS (
                SELECT 1 FROM allotments WHERE booking_id = $1
            ) AS has_operational_records
            `,
            [booking.id]
        );
        if (operationalRecords.rows[0].has_operational_records) {
            await client.query("ROLLBACK");
            return res.status(409).json({
                success: false,
                message: "This booking already has payment or allotment records and cannot be edited.",
            });
        }

        const existingGuestResult = await client.query(
            `
            SELECT bg.guest_id, g.relationship, g.gender, g.guest_category
            FROM booking_guests bg
            INNER JOIN guests g ON g.id = bg.guest_id
            WHERE bg.booking_id = $1
            `,
            [booking.id]
        );
        const existingGuestIds = new Set<string>(
            existingGuestResult.rows.map((row) => String(row.guest_id))
        );
        const existingRelationships = new Map<string, string>(
            existingGuestResult.rows.map((row) => [
                String(row.guest_id),
                String(row.relationship ?? "").toUpperCase(),
            ])
        );
        const existingGenders = new Map<string, string>(
            existingGuestResult.rows.map((row) => [
                String(row.guest_id),
                String(row.gender ?? "").toUpperCase(),
            ])
        );
        const existingGuestCategories = new Map<string, string>(
            existingGuestResult.rows.map((row) => [
                String(row.guest_id),
                String(row.guest_category ?? row.gender ?? "").toUpperCase(),
            ])
        );
        if (guestIds.some((id: string) => !existingGuestIds.has(id))) {
            await client.query("ROLLBACK");
            return res.status(400).json({
                success: false,
                message: "A guest ID does not belong to this booking.",
            });
        }

        const retainedGuestIds: string[] = [];
        const savedGuests: Array<{ id: string }> = [];
        for (let index = 0; index < guests.length; index++) {
            const guest = guests[index];
            if (typeof guest.id === "string" && guest.id) {
                await client.query(
                    `
                    UPDATE guests
                    SET
                        guest_name = $2,
                        gender = $3,
                        guest_category = $4,
                        relationship = $5,
                        mobile_number = $6,
                        address = $7,
                        relationship_proof_type = $8,
                        relationship_proof_number = $9,
                        aadhaar_number = COALESCE(NULLIF($10, ''), aadhaar_number),
                        age = $11
                    WHERE id = $1
                    `,
                    [
                        guest.id,
                        guest.name.trim(),
                        ["CHILD", "GUEST"].includes(String(guest.gender).toUpperCase())
                            ? String(guest.actualGender).toUpperCase()
                            : String(guest.gender).toUpperCase(),
                        String(guest.gender).toUpperCase(),
                        String(guest.relationship).toUpperCase(),
                        guest.mobile,
                        guest.address || null,
                        guest.relationshipProofType || null,
                        guest.relationshipProofNumber || null,
                        guest.aadhaar || "",
                        guest.age == null ? null : Number(guest.age),
                    ]
                );
                retainedGuestIds.push(guest.id);
                savedGuests.push({ id: guest.id });
            } else {
                const guestResult = await client.query(
                    `
                    INSERT INTO guests (
                        guest_name,
                        gender,
                        guest_category,
                        mobile_number,
                        address,
                        relationship,
                        relationship_proof_type,
                        relationship_proof_number,
                        aadhaar_number,
                        age
                    )
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                    RETURNING id
                    `,
                    [
                        guest.name.trim(),
                        ["CHILD", "GUEST"].includes(String(guest.gender).toUpperCase())
                            ? String(guest.actualGender).toUpperCase()
                            : String(guest.gender).toUpperCase(),
                        String(guest.gender).toUpperCase(),
                        guest.mobile,
                        guest.address || null,
                        String(guest.relationship).toUpperCase(),
                        guest.relationshipProofType || null,
                        guest.relationshipProofNumber || null,
                        guest.aadhaar || null,
                        guest.age == null ? null : Number(guest.age),
                    ]
                );
                retainedGuestIds.push(guestResult.rows[0].id);
                savedGuests.push({ id: guestResult.rows[0].id });
                await client.query(
                    `
                    INSERT INTO booking_guests (
                        booking_id,
                        guest_id,
                        is_primary_guest
                    )
                    VALUES ($1, $2, $3)
                    `,
                    [booking.id, guestResult.rows[0].id, index === 0]
                );
            }
        }

        for (let index = 0; index < savedGuests.length; index++) {
            await client.query(
                `
                UPDATE booking_guests
                SET is_primary_guest = $3
                WHERE booking_id = $1 AND guest_id = $2
                `,
                [booking.id, savedGuests[index].id, index === 0]
            );
        }

        const removedGuestIds = [...existingGuestIds].filter(
            (id) => !retainedGuestIds.includes(id)
        );
        const bookingTermsChanged =
            booking.booking_type !== booking_type ||
            booking.check_in_date !== checkInDate ||
            booking.check_out_date !== checkOutDate ||
            Number(booking.number_of_guests) !== guestCount ||
            removedGuestIds.length > 0 ||
            guests.some(
                (guest: Record<string, unknown>) =>
                    !guest.id ||
                    (
                        typeof guest.id === "string" &&
                        (
                            existingRelationships.get(guest.id) !==
                                String(guest.relationship ?? "").toUpperCase() ||
                            existingGenders.get(guest.id) !==
                                (
                                    ["CHILD", "GUEST"].includes(
                                        String(guest.gender ?? "").toUpperCase()
                                    )
                                        ? String(guest.actualGender ?? "").toUpperCase()
                                        : String(guest.gender ?? "").toUpperCase()
                                ) ||
                            existingGuestCategories.get(guest.id) !==
                                String(guest.gender ?? "").toUpperCase()
                        )
                    )
            );
        const approvalMustReset =
            booking.approval_status === "APPROVED" &&
            bookingTermsChanged;

        if (removedGuestIds.length > 0) {
            await client.query(
                "DELETE FROM booking_acceptances WHERE booking_id = $1 AND guest_id = ANY($2::UUID[])",
                [booking.id, removedGuestIds]
            );
            await client.query(
                "DELETE FROM booking_documents WHERE booking_id = $1 AND guest_id = ANY($2::UUID[])",
                [booking.id, removedGuestIds]
            );
            await client.query(
                "DELETE FROM booking_guests WHERE booking_id = $1 AND guest_id = ANY($2::UUID[])",
                [booking.id, removedGuestIds]
            );
        }

        await client.query(
            `
            UPDATE bookings
            SET
                booking_type = $2,
                check_in_date = $3,
                expected_check_out_date = $4,
                number_of_guests = $5,
                acceptance_status = CASE
                    WHEN $6 THEN 'PENDING'
                    ELSE acceptance_status
                END,
                approval_status = CASE
                    WHEN $7 THEN 'PENDING'
                    ELSE approval_status
                END,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $1
            `,
            [
                booking.id,
                booking_type,
                checkInDate,
                checkOutDate,
                guestCount,
                bookingTermsChanged,
                approvalMustReset,
            ]
        );
        if (Object.keys(stayTimes).length > 0) {
            await client.query(`
                INSERT INTO booking_workflow_progress (booking_id, current_step, progress_data, updated_by)
                VALUES ($1, 'AVAILABILITY', $2::JSONB, $3)
                ON CONFLICT (booking_id) DO UPDATE SET
                    progress_data = booking_workflow_progress.progress_data || EXCLUDED.progress_data,
                    updated_by = EXCLUDED.updated_by,
                    updated_at = CURRENT_TIMESTAMP
            `, [booking.id, JSON.stringify(stayTimes), userId]);
        }
        await client.query(
            `
            UPDATE booking_service_members
            SET
                service_number = $2,
                rank = $3,
                full_name = $4,
                mobile_number = $5,
                address = $6,
                structured_address = CASE WHEN address = $6 THEN structured_address ELSE NULL END,
                aadhaar_number = COALESCE(NULLIF($7, ''), aadhaar_number),
                applicant_type = COALESCE(NULLIF($8, ''), applicant_type),
                email = COALESCE(NULLIF($9, ''), email)
            WHERE booking_id = $1
            `,
            [
                booking.id,
                applicant.serviceNumber,
                applicant.rank,
                serviceMember.full_name.trim(),
                serviceMember.mobile_number,
                serviceMember.address.trim(),
                applicant.aadhaar ?? "",
                applicant.type,
                serviceMember.email || "",
            ]
        );

        const bookingPersonFile = uploadedFiles.find(
            (file) => file.fieldname === "booking_person_document"
        );
        const encryptedBookingPersonDocument = bookingPersonFile
            ? encryptBookingDocument(
                bookingPersonFile.buffer,
                getDocumentEncryptionKey()
            )
            : null;
        const familyMemberId = await saveApplicantProfile(client, applicant, serviceMember,
            bookingPersonFile && encryptedBookingPersonDocument
                ? { contentType: bookingPersonFile.mimetype, encrypted: encryptedBookingPersonDocument } : null,
            userId);

        if (structuredAddress) {
            await client.query("UPDATE booking_service_members SET structured_address = $2::jsonb WHERE booking_id = $1", [booking.id, JSON.stringify(structuredAddress)]);
            await client.query("UPDATE service_member_profiles SET structured_address = $2::jsonb WHERE id = $1", [familyMemberId, JSON.stringify(structuredAddress)]);
        }

        if (bookingTermsChanged) {
            await client.query(
                "DELETE FROM booking_pricing WHERE booking_id = $1",
                [booking.id]
            );
        }
        if (approvalMustReset) {
            await client.query(
                `
                UPDATE booking_approvals
                SET
                    approval_status = 'PENDING',
                    approved_at = NULL,
                    remarks = CONCAT(
                        COALESCE(remarks, ''),
                        CASE
                            WHEN COALESCE(remarks, '') = '' THEN ''
                            ELSE ' | '
                        END,
                        'Re-approval required after booking changes.'
                    )
                WHERE booking_id = $1
                  AND approval_status = 'APPROVED'
                `,
                [booking.id]
            );
        }

        if (uploadedFiles.length > 0) {
            const documentKey = getDocumentEncryptionKey();
            const seenDocumentFields = new Set<string>();
            for (const file of uploadedFiles) {
                const guestMatch =
                    /^occupant_document_(\d+)$/.exec(file.fieldname);
                const guestIndex = guestMatch ? Number(guestMatch[1]) : -1;
                if (
                    file.fieldname !== "booking_person_document" &&
                    (guestIndex < 0 || guestIndex >= savedGuests.length)
                ) {
                    await client.query("ROLLBACK");
                    return res.status(400).json({
                        success: false,
                        message: "An uploaded document is not associated with a booking person or guest.",
                    });
                }
                if (seenDocumentFields.has(file.fieldname)) {
                    await client.query("ROLLBACK");
                    return res.status(400).json({
                        success: false,
                        message: "Only one document may be uploaded for each booking person or guest.",
                    });
                }
                if (!isSupportedDocument(file)) {
                    await client.query("ROLLBACK");
                    return res.status(400).json({
                        success: false,
                        message: "Documents must be valid PDF, JPEG, or PNG files.",
                    });
                }
                seenDocumentFields.add(file.fieldname);
                const encrypted = encryptBookingDocument(file.buffer, documentKey);
                await client.query(
                    `
                    INSERT INTO booking_documents (
                        id,
                        booking_id,
                        guest_id,
                        person_type,
                        content_type,
                        encrypted_content,
                        iv,
                        auth_tag,
                        uploaded_by
                    )
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                    `,
                    [
                        randomUUID(),
                        booking.id,
                        guestIndex < 0 ? null : savedGuests[guestIndex].id,
                        guestIndex < 0 ? "BOOKING_PERSON" : "OCCUPANT",
                        file.mimetype,
                        encrypted.encryptedContent,
                        encrypted.iv,
                        encrypted.authTag,
                        userId,
                    ]
                );
            }
        }

        for (let index = 0; index < guests.length; index++) {
            const guest = guests[index];
            const guestFile = uploadedFiles.find(
                (file) => file.fieldname === `occupant_document_${index}`
            );
            const encryptedGuestDocument = guestFile
                ? encryptBookingDocument(
                    guestFile.buffer,
                    getDocumentEncryptionKey()
                )
                : null;
            const actualGender = ["CHILD", "GUEST"].includes(
                String(guest.gender).trim().toUpperCase()
            )
                ? String(guest.actualGender).trim().toUpperCase()
                : String(guest.gender).trim().toUpperCase();
            const aadhaar = String(guest.aadhaar ?? "").trim();
            const identityKey = aadhaar
                ? `AADHAAR:${aadhaar}`
                : `LEGACY:${guest.id ?? savedGuests[index].id}`;
            const familyProfileId =
                typeof guest.family_profile_id === "string"
                    ? guest.family_profile_id
                    : null;

            const familyGuestResult = familyProfileId
                ? await client.query(
                    `
                    UPDATE service_member_guest_profiles
                    SET
                        identity_key = $3,
                        guest_name = $4,
                        gender = $5,
                        guest_category = $6,
                        relationship = $7,
                        mobile_number = $8,
                        address = $9,
                        aadhaar_number = NULLIF($10, ''),
                        relationship_proof_type = $11,
                        relationship_proof_number = $12,
                        document_content_type = COALESCE($13, document_content_type),
                        document_encrypted_content = COALESCE($14, document_encrypted_content),
                        document_iv = COALESCE($15, document_iv),
                        document_auth_tag = COALESCE($16, document_auth_tag),
                        updated_by = $17,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = $1 AND service_member_id = $2
                    RETURNING id
                    `,
                    [
                        familyProfileId,
                        familyMemberId,
                        identityKey,
                        String(guest.name).trim(),
                        actualGender,
                        String(guest.gender).trim().toUpperCase(),
                        String(guest.relationship).trim().toUpperCase(),
                        guest.mobile,
                        guest.address || null,
                        aadhaar,
                        guest.relationshipProofType || null,
                        guest.relationshipProofNumber || null,
                        guestFile?.mimetype ?? null,
                        encryptedGuestDocument?.encryptedContent ?? null,
                        encryptedGuestDocument?.iv ?? null,
                        encryptedGuestDocument?.authTag ?? null,
                        userId,
                    ]
                )
                : await client.query(
                    `
                    INSERT INTO service_member_guest_profiles (
                        service_member_id, identity_key, guest_name, gender,
                        guest_category, relationship, mobile_number, address,
                        aadhaar_number, relationship_proof_type,
                        relationship_proof_number, document_content_type,
                        document_encrypted_content, document_iv, document_auth_tag,
                        created_by, updated_by
                    )
                    VALUES (
                        $1, $2, $3, $4, $5, $6, $7, $8, NULLIF($9, ''),
                        $10, $11, $12, $13, $14, $15, $16, $16
                    )
                    ON CONFLICT (service_member_id, identity_key)
                    DO UPDATE SET
                        guest_name = EXCLUDED.guest_name,
                        gender = EXCLUDED.gender,
                        guest_category = EXCLUDED.guest_category,
                        relationship = EXCLUDED.relationship,
                        mobile_number = EXCLUDED.mobile_number,
                        address = EXCLUDED.address,
                        aadhaar_number = EXCLUDED.aadhaar_number,
                        relationship_proof_type = EXCLUDED.relationship_proof_type,
                        relationship_proof_number = EXCLUDED.relationship_proof_number,
                        document_content_type = COALESCE(
                            EXCLUDED.document_content_type,
                            service_member_guest_profiles.document_content_type
                        ),
                        document_encrypted_content = COALESCE(
                            EXCLUDED.document_encrypted_content,
                            service_member_guest_profiles.document_encrypted_content
                        ),
                        document_iv = COALESCE(
                            EXCLUDED.document_iv,
                            service_member_guest_profiles.document_iv
                        ),
                        document_auth_tag = COALESCE(
                            EXCLUDED.document_auth_tag,
                            service_member_guest_profiles.document_auth_tag
                        ),
                        updated_by = EXCLUDED.updated_by,
                        updated_at = CURRENT_TIMESTAMP
                    RETURNING id
                    `,
                    [
                        familyMemberId,
                        identityKey,
                        String(guest.name).trim(),
                        actualGender,
                        String(guest.gender).trim().toUpperCase(),
                        String(guest.relationship).trim().toUpperCase(),
                        guest.mobile,
                        guest.address || null,
                        aadhaar,
                        guest.relationshipProofType || null,
                        guest.relationshipProofNumber || null,
                        guestFile?.mimetype ?? null,
                        encryptedGuestDocument?.encryptedContent ?? null,
                        encryptedGuestDocument?.iv ?? null,
                        encryptedGuestDocument?.authTag ?? null,
                        userId,
                    ]
                );

            const savedFamilyGuestId = familyGuestResult.rows[0]?.id;
            if (!savedFamilyGuestId) {
                await client.query("ROLLBACK");
                return res.status(400).json({
                    success: false,
                    message: "A selected saved guest profile is no longer available.",
                });
            }

            if (!guestFile && familyProfileId) {
                const hasBookingDocument = await client.query(
                    `
                    SELECT EXISTS (
                        SELECT 1
                        FROM booking_documents
                        WHERE booking_id = $1 AND guest_id = $2
                    ) AS has_document
                    `,
                    [booking.id, savedGuests[index].id]
                );
                if (!hasBookingDocument.rows[0].has_document) {
                    await client.query(
                        `
                        INSERT INTO booking_documents (
                            id, booking_id, guest_id, person_type, content_type,
                            encrypted_content, iv, auth_tag, uploaded_by
                        )
                        SELECT
                            $1, $2, $3, 'OCCUPANT', document_content_type,
                            document_encrypted_content, document_iv,
                            document_auth_tag, $4
                        FROM service_member_guest_profiles
                        WHERE id = $5 AND document_content_type IS NOT NULL
                        `,
                        [
                            randomUUID(),
                            booking.id,
                            savedGuests[index].id,
                            userId,
                            savedFamilyGuestId,
                        ]
                    );
                }
            }
        }

        await client.query("COMMIT");
        return res.json({
            success: true,
            booking: {
                id: booking.id,
                booking_reference: booking.booking_reference,
                approval_status: approvalMustReset
                    ? "PENDING"
                    : booking.approval_status,
            },
            guests: savedGuests,
        });
    } catch (error) {
        await client.query("ROLLBACK");
        if (
            typeof error === "object" &&
            error !== null &&
            "code" in error &&
            error.code === "23505"
        ) {
            return res.status(409).json({
                success: false,
                message: "A saved guest under this Service Number already uses that Aadhaar number.",
            });
        }
        console.error("Booking update error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to update this booking.",
        });
    } finally {
        client.release();
    }
});

router.delete("/:bookingId", async (req, res) => {
    const userId = req.authUser?.id;

    if (!userId) {
        return res.status(401).json({
            success: false,
            message: "Authentication is required.",
        });
    }

    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const bookingResult = await client.query(
            `
            SELECT id, created_by, booking_status, approval_status
            FROM bookings
            WHERE id = $1
            FOR UPDATE
            `,
            [req.params.bookingId]
        );

        if (bookingResult.rowCount === 0) {
            await client.query("ROLLBACK");
            return res.status(404).json({
                success: false,
                message: "Booking was not found.",
            });
        }

        const booking = bookingResult.rows[0];
        if (
            booking.created_by !== userId &&
            req.authUser?.role !== "ADMIN"
        ) {
            await client.query("ROLLBACK");
            return res.status(403).json({
                success: false,
                message: "Only the booking creator or an ADMIN can delete this booking.",
            });
        }

        if (
            booking.booking_status !== "PENDING_APPROVAL" ||
            booking.approval_status !== "PENDING"
        ) {
            await client.query("ROLLBACK");
            return res.status(409).json({
                success: false,
                message: "Only incomplete or pending bookings can be deleted.",
            });
        }

        const operationalRecords = await client.query(
            `
            SELECT EXISTS (
                SELECT 1 FROM payments WHERE booking_id = $1
            ) OR EXISTS (
                SELECT 1 FROM allotments WHERE booking_id = $1
            ) OR EXISTS (
                SELECT 1 FROM booking_legacy_bill_rates WHERE booking_id = $1
            ) AS has_operational_records
            `,
            [booking.id]
        );

        if (operationalRecords.rows[0].has_operational_records) {
            await client.query("ROLLBACK");
            return res.status(409).json({
                success: false,
                message: "This booking has financial or allotment records and cannot be deleted.",
            });
        }

        await client.query(
            "DELETE FROM booking_acceptances WHERE booking_id = $1",
            [booking.id]
        );
        await client.query(
            "DELETE FROM booking_guests WHERE booking_id = $1",
            [booking.id]
        );
        await client.query(
            "DELETE FROM booking_service_members WHERE booking_id = $1",
            [booking.id]
        );
        await client.query(
            "DELETE FROM booking_pricing WHERE booking_id = $1",
            [booking.id]
        );
        await client.query(
            "DELETE FROM bookings WHERE id = $1",
            [booking.id]
        );

        await client.query("COMMIT");
        return res.json({ success: true });
    } catch (error) {
        await client.query("ROLLBACK");
        console.error("Booking deletion error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to delete this booking.",
        });
    } finally {
        client.release();
    }
});

router.get("/:bookingId/resume", async (req, res) => {
    const userId = req.authUser?.id;

    if (!userId) {
        return res.status(401).json({
            success: false,
            message: "Authentication is required.",
        });
    }

    try {
        const bookingResult = await pool.query(
            `
            SELECT
                b.id,
                b.booking_reference,
                b.booking_type,
                b.check_in_date::TEXT AS check_in_date,
                b.expected_check_out_date::TEXT AS check_out_date,
                b.number_of_guests,
                b.booking_status,
                b.approval_status,
                b.created_by,
                sm.service_number,
                sm.rank AS service_rank,
                sm.full_name AS service_name,
                sm.mobile_number AS service_mobile,
                sm.address AS service_address,
                sm.structured_address AS service_structured_address,
                sm.applicant_type AS service_applicant_type,
                sm.email AS service_email,
                RIGHT(sm.aadhaar_number, 4) AS service_aadhaar_last4,
                EXISTS (
                    SELECT 1 FROM booking_documents document
                    WHERE document.booking_id = b.id AND document.person_type = 'BOOKING_PERSON'
                ) AS service_has_document,
                wp.current_step,
                wp.progress_data
            FROM bookings b
            LEFT JOIN booking_service_members sm
                ON sm.booking_id = b.id
            LEFT JOIN booking_workflow_progress wp
                ON wp.booking_id = b.id
            WHERE b.id = $1
            `,
            [req.params.bookingId]
        );

        if (bookingResult.rowCount === 0) {
            return res.status(404).json({
                success: false,
                message: "Booking was not found.",
            });
        }

        const booking = bookingResult.rows[0];
        const isAwaitingApproval =
            booking.booking_status === "PENDING_APPROVAL" &&
            booking.approval_status === "PENDING";
        const isApprovedPendingWorkflow =
            booking.booking_status === "PENDING_APPROVAL" &&
            booking.approval_status === "APPROVED";
        const canViewConfirmedInvoice = req.query.receptionist_dashboard === "1" &&
            ["RECEPTIONIST", "ADMIN"].includes(req.authUser?.role ?? "") &&
            ["ALLOTTED", "CHECKED_IN", "CHECKED_OUT"].includes(booking.booking_status);
        const canContinueApprovedWorkflow =
            isApprovedPendingWorkflow &&
            ["ADMIN", "RECEPTIONIST"].includes(
                String(req.authUser?.role ?? "")
            );

        if (
            booking.created_by !== userId &&
            req.authUser?.role !== "ADMIN" &&
            !canContinueApprovedWorkflow && !canViewConfirmedInvoice
        ) {
            return res.status(403).json({
                success: false,
                message: "Only the booking creator or an ADMIN can resume this booking.",
            });
        }

        if (
            !isAwaitingApproval &&
            !isApprovedPendingWorkflow && !canViewConfirmedInvoice
        ) {
            return res.status(409).json({
                success: false,
                message: "This booking is no longer at a resumable workflow stage.",
            });
        }

        const [
            guestResult,
            acceptanceResult,
            pricingResult,
            paymentResult,
            activeAllotmentResult,
            activeSelectionConflictResult,
        ] =
            await Promise.all([
                pool.query(
                    `
                    SELECT
                        g.id,
                        g.guest_name,
                        g.gender,
                        g.guest_category,
                        g.relationship,
                        g.mobile_number,
                        g.address,
                        g.age,
                        g.email,
                        RIGHT(g.aadhaar_number, 4) AS aadhaar_last4,
                        EXISTS (
                            SELECT 1 FROM booking_documents document
                            WHERE document.booking_id = bg.booking_id AND document.guest_id = g.id
                        ) AS has_document,
                        g.identity_proof_type,
                        g.relationship_proof_type,
                        g.relationship_proof_number,
                        g.identity_type,
                        bg.is_primary_guest
                    FROM booking_guests bg
                    INNER JOIN guests g ON g.id = bg.guest_id
                    WHERE bg.booking_id = $1
                    ORDER BY bg.is_primary_guest DESC, bg.created_at ASC
                    `,
                    [booking.id]
                ),
                pool.query(
                    `
                    SELECT
                        ba.guest_id,
                        g.guest_name,
                        ba.room_id,
                        r.room_number,
                        rc.category_name,
                        ba.approval_authority_role,
                        ba.bed_id,
                        ba.guest_type,
                        bd.bed_number
                    FROM booking_acceptances ba
                    INNER JOIN guests g ON g.id = ba.guest_id
                    INNER JOIN rooms r ON r.id = ba.room_id
                    INNER JOIN room_categories rc ON rc.id = r.category_id
                    LEFT JOIN beds bd ON bd.id = ba.bed_id
                    WHERE
                        ba.booking_id = $1
                        AND ba.acceptance_status = 'ACCEPTED'
                    ORDER BY g.guest_name
                    `,
                    [booking.id]
                ),
                pool.query(
                    `
                    SELECT
                        guest_type AS "guestType",
                        accommodation_category AS "accommodationCategory",
                        accommodation_rate AS "accommodationRate",
                        accommodation_days AS "accommodationDays",
                        accommodation_amount AS "accommodationAmount",
                        additional_retired_members AS "additionalRetiredMembers",
                        additional_retired_amount AS "additionalRetiredAmount",
                        additional_other_relations AS "additionalOtherRelations",
                        additional_other_relation_amount AS "additionalOtherRelationAmount",
                        additional_member_amount AS "additionalMemberAmount",
                        total_amount AS "totalAmount"
                    FROM booking_pricing
                    WHERE booking_id = $1
                    `,
                    [booking.id]
                ),
                pool.query(
                    `
                    SELECT
                        id,
                        amount,
                        payment_method,
                        transaction_number,
                        payment_date::TEXT AS payment_date,
                        cheque_date::TEXT AS cheque_date,
                        remarks,
                        SUM(amount) OVER () AS total_paid
                    FROM payments
                    WHERE booking_id = $1
                      AND UPPER(payment_status) IN ('SUCCESS', 'COMPLETED', 'PAID', 'RECEIVED')
                    ORDER BY created_at DESC
                    LIMIT 1
                    `,
                    [booking.id]
                ),
                pool.query(
                    `
                    SELECT 1
                    FROM allotments
                    WHERE booking_id = $1
                      AND allotment_status = 'ALLOTTED'
                    LIMIT 1
                    `,
                    [booking.id]
                ),
                pool.query(
                    `
                    SELECT 1
                    FROM booking_acceptances ba
                    INNER JOIN allotments a
                        ON a.room_id = ba.room_id
                        AND (a.bed_id IS NULL OR ba.bed_id IS NULL OR a.bed_id = ba.bed_id)
                    INNER JOIN check_ins ci
                        ON ci.allotment_id = a.id
                    WHERE ba.booking_id = $1
                      AND ba.acceptance_status = 'ACCEPTED'
                      AND a.booking_id <> ba.booking_id
                      AND a.allotment_status = 'ALLOTTED'
                      AND NOT EXISTS (
                          SELECT 1 FROM check_outs co
                          WHERE co.allotment_id = ci.allotment_id
                      )
                    LIMIT 1
                    `,
                    [booking.id]
                ),
            ]);

        const payment = paymentResult.rows[0] ?? null;
        const invoiceResult = payment
            ? await pool.query(
                `
                SELECT
                    bi.id,
                    bi.booking_id,
                    bi.invoice_number,
                    bi.invoice_type,
                    bi.invoice_date::TEXT AS invoice_date,
                    bi.amount,
                    bi.payment_id,
                    ${invoiceGeneratedAtSql} AS generated_at,
                    payments.payment_method,
                    payments.transaction_number,
                    payments.payment_date::TEXT AS payment_date
                FROM booking_invoices bi
                INNER JOIN payments
                    ON payments.id = bi.payment_id
                WHERE bi.payment_id = $1
                ORDER BY bi.created_at DESC
                LIMIT 1
                `,
                [payment.id]
            )
            : { rows: [] };
        const invoice = invoiceResult.rows[0] ?? null;

        const awaitingAuthority = isAwaitingApproval && acceptanceResult.rows.length === Number(booking.number_of_guests) &&
            pricingResult.rows.length > 0 && acceptanceResult.rows.some(
                (row) => row.approval_authority_role && row.approval_authority_role !== "RECEPTIONIST"
            );
        if (awaitingAuthority && !(req.authUser?.role === "RECEPTIONIST" && req.query.receptionist_dashboard === "1")) {
            return res.status(409).json({
                success: false,
                message: "Authority approval is required before continuing to payment.",
            });
        }

        const progressData =
            booking.progress_data &&
            typeof booking.progress_data === "object"
                ? booking.progress_data
                : {};
        const storedStep = String(booking.current_step || "");
        const acceptedCount = acceptanceResult.rows.length;
        const pricing = pricingResult.rows[0] ?? null;
        const hasOutstandingBalance = req.authUser?.role === "RECEPTIONIST" && payment && pricing &&
            Math.round(Number(payment.total_paid) * 100) < Math.round(Number(pricing.totalAmount) * 100);

        const currentStep = canViewConfirmedInvoice ? (invoice && pricing ? "CONFIRMED" : null)
            : awaitingAuthority ? "AWAITING_APPROVAL" : isApprovedPendingWorkflow
            ? acceptedCount !== Number(booking.number_of_guests) ||
                !pricing
                ? null
                : (activeSelectionConflictResult.rowCount ?? 0) > 0
                    ? "RESELECT_BED"
                : !payment
                    ? "PAYMENT"
                    : !invoice
                        ? "INVOICE"
                        : hasOutstandingBalance
                            ? "PAYMENT"
                            : (activeAllotmentResult.rowCount ?? 0) === 0
                                ? "ROOM_LOCKED"
                                : null
            : resolveResumableBookingStep({
                acceptedGuestCount: acceptedCount,
                requiredGuestCount: Number(booking.number_of_guests),
                storedStep,
                hasPricing: Boolean(pricing),
            });

        if (!currentStep) {
            return res.status(409).json({
                success: false,
                message: isApprovedPendingWorkflow
                    ? "The approved booking has already completed its next workflow step or is missing required booking data."
                    : "This booking has already completed its booking submission steps.",
            });
        }

        const invoiceCopies = canViewConfirmedInvoice ? await pool.query(`
            SELECT bi.id, bi.invoice_number, bi.invoice_type, bi.invoice_date::text, bi.amount,
                   ${invoiceGeneratedAtSql} AS generated_at,
                   p.id AS payment_id, p.payment_method, p.payment_date::text, p.transaction_number, p.remarks
            FROM booking_invoices bi JOIN payments p ON p.id = bi.payment_id
            WHERE bi.booking_id = $1 ORDER BY p.created_at DESC, p.id DESC
        `, [booking.id]) : null;

        return res.json({
            success: true,
            booking: {
                ...booking,
                service_member: {
                    service_number: booking.service_number,
                    rank: booking.service_rank,
                    full_name: booking.service_name,
                    mobile: booking.service_mobile,
                    address: booking.service_address,
                    structured_address: booking.service_structured_address,
                    applicant_type: booking.service_applicant_type,
                    email: booking.service_email,
                    aadhaar_last4: booking.service_aadhaar_last4,
                    has_document: booking.service_has_document,
                },
                guests: guestResult.rows,
            },
            current_step: currentStep,
            progress_data: progressData,
            accepted_accommodation: acceptanceResult.rows,
            pricing,
            payment,
            invoice,
            invoice_copies: invoiceCopies?.rows,
        });
    } catch (error) {
        console.error("Booking resume error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to load the saved booking progress.",
        });
    }
});

router.put("/:bookingId/progress", async (req, res) => {
    const userId = req.authUser?.id;
    const currentStep = req.body?.current_step;
    const progressData = req.body?.progress_data ?? {};

    if (!userId) {
        return res.status(401).json({
            success: false,
            message: "Authentication is required.",
        });
    }
    if (
        typeof currentStep !== "string" ||
        !resumableSteps.has(currentStep) &&
            currentStep !== "COMPLETED"
    ) {
        return res.status(400).json({
            success: false,
            message: "A valid booking workflow step is required.",
        });
    }
    if (
        !progressData ||
        typeof progressData !== "object" ||
        Array.isArray(progressData)
    ) {
        return res.status(400).json({
            success: false,
            message: "Booking progress data must be an object.",
        });
    }
    if ("vip_permission" in progressData) {
        return res.status(400).json({ message: "VIP permission is recorded when the booking is created." });
    }

    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const bookingResult = await client.query(
            `
            SELECT id, created_by, booking_status, approval_status, number_of_guests
            FROM bookings
            WHERE id = $1
            FOR UPDATE
            `,
            [req.params.bookingId]
        );
        if (bookingResult.rowCount === 0) {
            await client.query("ROLLBACK");
            return res.status(404).json({
                success: false,
                message: "Booking was not found.",
            });
        }

        const booking = bookingResult.rows[0];
        if (
            booking.created_by !== userId &&
            req.authUser?.role !== "ADMIN"
        ) {
            await client.query("ROLLBACK");
            return res.status(403).json({
                success: false,
                message: "Only the booking creator or an ADMIN can update its progress.",
            });
        }
        if (
            booking.booking_status !== "PENDING_APPROVAL" ||
            booking.approval_status !== "PENDING"
        ) {
            await client.query("ROLLBACK");
            return res.status(409).json({
                success: false,
                message: "Progress cannot be changed after the booking leaves the pending state.",
            });
        }

        if (["GUEST_TYPE", "RATE", "BOOKING_CONFIRMATION", "COMPLETED"].includes(currentStep)) {
            const acceptedResult = await client.query(
                `
                SELECT COUNT(DISTINCT guest_id)::INTEGER AS accepted_count
                FROM booking_acceptances
                WHERE booking_id = $1
                    AND acceptance_status = 'ACCEPTED'
                `,
                [booking.id]
            );
            if (
                Number(acceptedResult.rows[0]?.accepted_count ?? 0) <
                Number(booking.number_of_guests)
            ) {
                await client.query("ROLLBACK");
                return res.status(409).json({
                    success: false,
                    message: "Every guest must have an accepted accommodation before this step.",
                });
            }
        }

        if (currentStep === "COMPLETED") {
            const pricingResult = await client.query(
                "SELECT 1 FROM booking_pricing WHERE booking_id = $1 LIMIT 1",
                [booking.id]
            );
            if ((pricingResult.rowCount ?? 0) === 0) {
                await client.query("ROLLBACK");
                return res.status(409).json({
                    success: false,
                    message: "Pricing must be saved before completing the booking submission.",
                });
            }
        }

        const guestType = progressData.guest_type;
        if (
            guestType !== undefined &&
            !["ESM", "SERVING", "CIVILIAN"].includes(guestType)
        ) {
            await client.query("ROLLBACK");
            return res.status(400).json({
                success: false,
                message: "The saved guest type is invalid.",
            });
        }

        const selections = progressData.availability_selections;
        if (selections !== undefined) {
            if (
                !Array.isArray(selections) ||
                selections.length > Number(booking.number_of_guests) ||
                selections.some((selection: unknown) =>
                    !selection ||
                    typeof selection !== "object" ||
                    typeof (selection as Record<string, unknown>).roomId !== "string" ||
                    typeof (selection as Record<string, unknown>).guestId !== "string"
                )
            ) {
                await client.query("ROLLBACK");
                return res.status(400).json({
                    success: false,
                    message: "Saved accommodation selections are invalid.",
                });
            }

            const guestIds = await client.query(
                "SELECT guest_id FROM booking_guests WHERE booking_id = $1",
                [booking.id]
            );
            const bookingGuestIds = new Set(
                guestIds.rows.map((row) => row.guest_id)
            );
            if (
                selections.some(
                    (selection: { guestId: string }) =>
                        !bookingGuestIds.has(selection.guestId)
                )
            ) {
                await client.query("ROLLBACK");
                return res.status(400).json({
                    success: false,
                    message: "A saved accommodation selection references a guest outside this booking.",
                });
            }
        }

        await client.query(
            `
            INSERT INTO booking_workflow_progress (
                booking_id, current_step, progress_data, updated_by, updated_at
            )
            VALUES ($1, $2, $3::JSONB, $4, CURRENT_TIMESTAMP)
            ON CONFLICT (booking_id)
            DO UPDATE SET
                current_step = EXCLUDED.current_step,
                progress_data =
                    booking_workflow_progress.progress_data ||
                    EXCLUDED.progress_data,
                updated_by = EXCLUDED.updated_by,
                updated_at = CURRENT_TIMESTAMP
            `,
            [booking.id, currentStep, JSON.stringify(progressData), userId]
        );
        await client.query("COMMIT");
        return res.json({ success: true, current_step: currentStep });
    } catch (error) {
        await client.query("ROLLBACK");
        console.error("Booking progress update error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to save booking progress.",
        });
    } finally {
        client.release();
    }
});

router.post("/:bookingId/pricing", async (req, res) => {
    const userId = req.authUser?.id;

    if (!userId) {
        return res.status(401).json({
            success: false,
            message: "Authentication is required.",
        });
    }

    const supportedGuestTypes: GuestType[] = [
        "ESM",
        "SERVING",
        "CIVILIAN",
    ];
    const guestType = supportedGuestTypes.find(
        (value) => value === req.body?.guest_type
    );
    const requestedCategory =
        req.body?.accommodation_category;

    if (!guestType) {
        return res.status(400).json({
            success: false,
            message: "A valid guest type is required.",
        });
    }

    if (typeof requestedCategory !== "string") {
        return res.status(400).json({
            success: false,
            message: "Accommodation category is required.",
        });
    }

    const client = await pool.connect();

    try {
        await client.query("BEGIN");
        if (await acknowledgeOrClaimDirectStep(client, req, res, req.params.bookingId, "pricing")) return;

        const bookingResult = await client.query(
            `
            SELECT
                id,
                created_by,
                number_of_guests,
                check_in_date::TEXT AS check_in_date,
                expected_check_out_date::TEXT AS check_out_date,
                COALESCE(
                    NULLIF((
                        SELECT progress_data ->> 'check_in_time'
                        FROM booking_workflow_progress
                        WHERE booking_id = bookings.id
                    ), ''),
                    '13:00'
                ) AS check_in_time,
                COALESCE(
                    NULLIF((
                        SELECT progress_data ->> 'expected_check_out_time'
                        FROM booking_workflow_progress
                        WHERE booking_id = bookings.id
                    ), ''),
                    '13:00'
                ) AS check_out_time,
                approval_status
            FROM bookings
            WHERE id = $1
            FOR UPDATE
            `,
            [req.params.bookingId]
        );

        if (bookingResult.rowCount === 0) {
            await client.query("ROLLBACK");
            return res.status(404).json({
                success: false,
                message: "Booking was not found.",
            });
        }

        const booking = bookingResult.rows[0];

        if (
            booking.created_by !== userId &&
            req.authUser?.role !== "ADMIN"
        ) {
            await client.query("ROLLBACK");
            return res.status(403).json({
                success: false,
                message:
                    "Only the booking creator or an ADMIN can save its pricing.",
            });
        }

        if (booking.approval_status !== "PENDING") {
            await client.query("ROLLBACK");
            return res.status(409).json({
                success: false,
                message: "Pricing cannot be changed after the booking is approved or rejected.",
            });
        }

        const existingPayment = await client.query(
            "SELECT 1 FROM payments WHERE booking_id = $1 LIMIT 1",
            [booking.id]
        );

        if ((existingPayment.rowCount ?? 0) > 0) {
            await client.query("ROLLBACK");
            return res.status(409).json({
                success: false,
                message: "Pricing cannot be changed after a payment has been recorded.",
            });
        }

        const acceptanceResult = await client.query(
            `
            SELECT
                rc.category_name,
                COUNT(DISTINCT ba.guest_id)::INTEGER AS guest_count,
                COUNT(DISTINCT ba.guest_id) FILTER (WHERE ba.bed_id IS NOT NULL)::INTEGER AS bed_guest_count,
                COUNT(DISTINCT ba.room_id)::INTEGER AS room_count
            FROM booking_acceptances ba
            INNER JOIN rooms r
                ON r.id = ba.room_id
            INNER JOIN room_categories rc
                ON rc.id = r.category_id
            WHERE
                ba.booking_id = $1
                AND ba.acceptance_status = 'ACCEPTED'
            GROUP BY rc.category_name
            `,
            [booking.id]
        );

        const acceptedGuestCount = acceptanceResult.rows.reduce((sum, row) => sum + Number(row.guest_count), 0);
        if (acceptedGuestCount !== Number(booking.number_of_guests)) {
            await client.query("ROLLBACK");
            return res.status(400).json({
                success: false,
                message:
                    "Every guest must have an accepted room or bed before pricing.",
            });
        }

        const overCapacityRoom = await client.query(
            `
            SELECT r.room_number
            FROM booking_acceptances ba
            INNER JOIN rooms r
                ON r.id = ba.room_id
            INNER JOIN room_categories rc ON rc.id = r.category_id
            INNER JOIN guests g ON g.id = ba.guest_id
            LEFT JOIN room_rate_cards card
                ON card.room_id = r.id
            WHERE
                ba.booking_id = $1
                AND ba.acceptance_status = 'ACCEPTED'
            GROUP BY
                r.id,
                r.room_number,
                r.total_beds,
                card.room_capacity,
                card.bed_capacity
            HAVING COUNT(DISTINCT ba.guest_id) FILTER (WHERE
                ba.bed_id IS NOT NULL OR UPPER(TRIM(rc.category_name)) IN ('DM', 'DORMITORY', 'HALL')
                OR NOT ${childSharingRoom}
            ) > LEAST(
                r.total_beds,
                COALESCE(card.room_capacity, r.total_beds),
                COALESCE(card.bed_capacity, r.total_beds)
            )
            LIMIT 1
            `,
            [booking.id]
        );
        if ((overCapacityRoom.rowCount ?? 0) > 0) {
            await client.query("ROLLBACK");
            return res.status(409).json({
                success: false,
                message:
                    `Accepted occupants exceed the configured capacity for room ${overCapacityRoom.rows[0].room_number}.`,
            });
        }

        const acceptedCategories = acceptanceResult.rows.map((row) =>
            normalizePricingAccommodationCategory(row.category_name) ??
            row.category_name.trim().toUpperCase().replace(/[\s-]+/g, "_")
        );
        const requestedNormalized =
            normalizePricingAccommodationCategory(requestedCategory);
        const bedGuestCount = acceptanceResult.rows.reduce((sum, row) => sum + Number(row.bed_guest_count), 0);

        const accommodationCategory = requestedNormalized;

        if (!accommodationCategory) {
            await client.query("ROLLBACK");
            return res.status(400).json({
                success: false,
                message:
                    `Pricing is not configured for accommodation category "${requestedCategory}".`,
            });
        }

        if (
            !acceptedCategories.includes(accommodationCategory) ||
            (acceptedCategories.length > 1 && (
                bedGuestCount !== acceptedGuestCount ||
                acceptedCategories.some((category) => category !== "DORMITORY" && category !== "HALL")
            ))
        ) {
            await client.query("ROLLBACK");
            return res.status(400).json({
                success: false,
                message:
                    "The displayed accommodation category does not match the accepted room or bed.",
            });
        }

        const pricedByBed = accommodationCategory === "DORMITORY" ||
            (accommodationCategory === "HALL" && bedGuestCount > 0);
        const bedGuestTypes: Record<string, GuestType> = {};
        if (pricedByBed) {
            const acceptedBeds = await client.query(
                `
                SELECT guest_id, bed_id, guest_type
                FROM booking_acceptances
                WHERE booking_id = $1
                  AND acceptance_status = 'ACCEPTED'
                ORDER BY guest_id
                FOR UPDATE
                `,
                [booking.id]
            );
            if (
                acceptedBeds.rows.length !== acceptedGuestCount ||
                acceptedBeds.rows.some((row) => !row.bed_id)
            ) {
                await client.query("ROLLBACK");
                return res.status(400).json({
                    success: false,
                    message:
                        "Every guest in a bed booking must have an assigned bed before selecting guest types.",
                });
            }

            const requestedGuestTypes = req.body?.guest_types_by_guest;
            const suppliedGuestTypes =
                requestedGuestTypes !== null &&
                typeof requestedGuestTypes === "object" &&
                !Array.isArray(requestedGuestTypes)
                    ? requestedGuestTypes as Record<string, unknown>
                    : null;
            if (requestedGuestTypes !== undefined && !suppliedGuestTypes) {
                await client.query("ROLLBACK");
                return res.status(400).json({
                    success: false,
                    message: "Guest types must be provided as a guest ID map.",
                });
            }

            const acceptedGuestIds = new Set(
                acceptedBeds.rows.map((row) => String(row.guest_id))
            );
            if (suppliedGuestTypes) {
                const suppliedGuestIds = Object.keys(suppliedGuestTypes);
                if (
                    suppliedGuestIds.length !== acceptedGuestIds.size ||
                    suppliedGuestIds.some((guestId) => !acceptedGuestIds.has(guestId))
                ) {
                    await client.query("ROLLBACK");
                    return res.status(400).json({
                        success: false,
                        message:
                            "Select an Occupancy Category for every guest assigned to a bed.",
                    });
                }
            }

            for (const row of acceptedBeds.rows) {
                const guestId = String(row.guest_id);
                const guestTypeForOccupant = suppliedGuestTypes
                    ? suppliedGuestTypes[guestId]
                    : row.guest_type ?? (accommodationCategory === "HALL" ? guestType : null);
                if (!isGuestType(guestTypeForOccupant)) {
                    await client.query("ROLLBACK");
                    return res.status(400).json({
                        success: false,
                        message:
                            "Select Ex-Serviceman, Serving, or Civilian for every guest assigned to a bed.",
                    });
                }

                bedGuestTypes[guestId] = guestTypeForOccupant;
                if (row.guest_type !== guestTypeForOccupant) {
                    await client.query(
                        `
                        UPDATE booking_acceptances
                        SET guest_type = $3
                        WHERE booking_id = $1
                          AND guest_id = $2
                          AND acceptance_status = 'ACCEPTED'
                        `,
                        [booking.id, guestId, guestTypeForOccupant]
                    );
                }
            }
        }

        const rateField = roomRateColumnForGuestType(guestType);
        let unitRates: number[];
        let accommodationUnits = acceptanceResult.rows.reduce((sum, row) => sum + Number(row.room_count), 0);
        let bookingUnitCharges: Array<{
            roomId: string;
            bedId: string | null;
            dailyRate: number;
            stayAmount: number;
        }> = [];
        let dmBedRateDetails: Array<{
            roomId: string;
            bedId: string;
            roomName: string;
            bedNumber: number;
            guestName: string;
            relationship: string;
            guestType: GuestType;
            dailyRate: number;
            stayAmount: number;
        }> = [];

        if (pricedByBed) {
            const bedRateResult = await client.query(
                `
                SELECT
                    r.id AS room_id,
                    bd.id AS bed_id,
                    r.room_number,
                    bd.bed_number,
                    g.guest_name,
                    g.relationship,
                    g.gender,
                    rc.category_name,
                    r.gender_restriction,
                    r.allowed_gender,
                    ba.guest_type,
                    card.esm_room_rate,
                    card.serving_room_rate,
                    card.civilian_room_rate
                FROM booking_acceptances ba
                INNER JOIN booking_guests bg
                    ON bg.booking_id = ba.booking_id
                    AND bg.guest_id = ba.guest_id
                INNER JOIN guests g
                    ON g.id = ba.guest_id
                INNER JOIN rooms r
                    ON r.id = ba.room_id
                INNER JOIN room_categories rc
                    ON rc.id = r.category_id
                INNER JOIN beds bd
                    ON bd.id = ba.bed_id
                LEFT JOIN room_rate_cards card
                    ON card.room_id = r.id
                WHERE
                    ba.booking_id = $1
                    AND ba.acceptance_status = 'ACCEPTED'
                ORDER BY r.room_number, bd.bed_number
                `,
                [booking.id]
            );

            if (bedRateResult.rows.length !== acceptedGuestCount) {
                await client.query("ROLLBACK");
                return res.status(400).json({
                    success: false,
                    message: "Every guest in a bed booking must have an accepted bed before pricing.",
                });
            }

            const resolvedBedRates = bedRateResult.rows.map(
                (row: {
                    room_id: string;
                    bed_id: string;
                    room_number: string;
                    bed_number: number;
                    guest_name: string;
                    relationship: string | null;
                    gender: string | null;
                    category_name: string;
                    gender_restriction: string | null;
                    allowed_gender: string | null;
                    guest_type: string | null;
                    esm_room_rate: string | number | null;
                    serving_room_rate: string | number | null;
                    civilian_room_rate: string | number | null;
                }) => {
                    if (!isRoomGenderAllowed(effectiveRoomGenderRestriction(row.category_name, row.gender_restriction), row.gender) ||
                        !isRoomGenderAllowed(row.allowed_gender, row.gender)) {
                        throw new BookingPricingInputError(`The selected guest cannot occupy a bed in ${row.room_number}.`);
                    }
                    const relationship = String(row.relationship || "OTHER").toUpperCase();
                    const occupantGuestType = resolveDormitoryGuestType(
                        isGuestType(row.guest_type) ? row.guest_type : null,
                        relationship,
                        guestType
                    );
                    const configuredRate =
                        occupantGuestType === "ESM"
                            ? row.esm_room_rate
                            : occupantGuestType === "SERVING"
                                ? row.serving_room_rate
                                : row.civilian_room_rate;

                    return {
                        roomId: String(row.room_id),
                        bedId: String(row.bed_id),
                        roomName: row.room_number,
                        bedNumber: Number(row.bed_number),
                        guestName: row.guest_name,
                        relationship,
                        guestType: occupantGuestType,
                        dailyRate: configuredRate === null
                            ? Number.NaN
                            : Number(configuredRate),
                    };
                }
            );

            unitRates = resolvedBedRates.map((detail) => detail.dailyRate);
            accommodationUnits = resolvedBedRates.length;
            dmBedRateDetails = resolvedBedRates.map((detail) => ({
                ...detail,
                stayAmount: 0,
            }));
        } else {
            const rateResult = await client.query(
                `
                SELECT DISTINCT
                    r.id AS unit_id,
                    r.id AS room_id,
                    card.${rateField} AS unit_rate
                FROM booking_acceptances ba
                INNER JOIN rooms r
                    ON r.id = ba.room_id
                LEFT JOIN room_rate_cards card
                    ON card.room_id = r.id
                WHERE
                    ba.booking_id = $1
                    AND ba.acceptance_status = 'ACCEPTED'
                ORDER BY unit_id
                `,
                [booking.id]
            );
            const resolvedRoomRates = rateResult.rows.map(
                (row: { room_id: string; unit_rate: string | number | null }) => ({
                    roomId: String(row.room_id),
                    dailyRate: row.unit_rate === null ? Number.NaN : Number(row.unit_rate),
                })
            );
            unitRates = resolvedRoomRates.map((unit) => unit.dailyRate);
            bookingUnitCharges = resolvedRoomRates.map((unit) => ({
                roomId: unit.roomId,
                bedId: null,
                dailyRate: unit.dailyRate,
                stayAmount: 0,
            }));
        }

        const pricing = calculateBookingPricing({
            guestType,
            accommodationCategory,
            checkInDate: booking.check_in_date,
            checkInTime: booking.check_in_time,
            checkOutDate: booking.check_out_date,
            checkOutTime: booking.check_out_time,
            roomCount: accommodationUnits,
            unitRates,
        });

        if (dmBedRateDetails.length > 0) {
            dmBedRateDetails = dmBedRateDetails.map((detail) => ({
                ...detail,
                stayAmount: Math.round(
                    (detail.dailyRate * pricing.accommodationDays + Number.EPSILON) * 100
                ) / 100,
            }));
            bookingUnitCharges = dmBedRateDetails.map((detail) => ({
                roomId: detail.roomId,
                bedId: detail.bedId,
                dailyRate: detail.dailyRate,
                stayAmount: detail.stayAmount,
            }));
        } else {
            bookingUnitCharges = bookingUnitCharges.map((unit) => ({
                ...unit,
                stayAmount: Math.round(
                    (unit.dailyRate * pricing.accommodationDays + Number.EPSILON) * 100
                ) / 100,
            }));
        }

        const savedPricing = await client.query(
            `
            INSERT INTO booking_pricing (
                booking_id,
                guest_type,
                accommodation_category,
                accommodation_rate,
                accommodation_days,
                accommodation_amount,
                additional_retired_members,
                additional_retired_amount,
                additional_other_relations,
                additional_other_relation_amount,
                additional_member_amount,
                total_amount,
                calculated_by
            )
            VALUES (
                $1, $2, $3, $4, $5, $6, $7,
                $8, $9, $10, $11, $12, $13
            )
            ON CONFLICT (booking_id)
            DO UPDATE SET
                guest_type = EXCLUDED.guest_type,
                accommodation_category =
                    EXCLUDED.accommodation_category,
                accommodation_rate =
                    EXCLUDED.accommodation_rate,
                accommodation_days =
                    EXCLUDED.accommodation_days,
                accommodation_amount =
                    EXCLUDED.accommodation_amount,
                additional_retired_members =
                    EXCLUDED.additional_retired_members,
                additional_retired_amount =
                    EXCLUDED.additional_retired_amount,
                additional_other_relations =
                    EXCLUDED.additional_other_relations,
                additional_other_relation_amount =
                    EXCLUDED.additional_other_relation_amount,
                additional_member_amount =
                    EXCLUDED.additional_member_amount,
                total_amount = EXCLUDED.total_amount,
                calculated_by = EXCLUDED.calculated_by,
                updated_at = CURRENT_TIMESTAMP
            RETURNING
                booking_id,
                guest_type AS "guestType",
                accommodation_category AS "accommodationCategory",
                accommodation_rate AS "accommodationRate",
                accommodation_days AS "accommodationDays",
                accommodation_amount AS "accommodationAmount",
                additional_retired_members AS "additionalRetiredMembers",
                additional_retired_amount AS "additionalRetiredAmount",
                additional_other_relations AS "additionalOtherRelations",
                additional_other_relation_amount AS "additionalOtherRelationAmount",
                additional_member_amount AS "additionalMemberAmount",
                total_amount AS "totalAmount"
            `,
            [
                booking.id,
                pricing.guestType,
                pricing.accommodationCategory,
                pricing.accommodationRate,
                pricing.accommodationDays,
                pricing.accommodationAmount,
                pricing.additionalRetiredMembers,
                pricing.additionalRetiredAmount,
                pricing.additionalOtherRelations,
                pricing.additionalOtherRelationAmount,
                pricing.additionalMemberAmount,
                pricing.totalAmount,
                userId,
            ]
        );

        await client.query(
            "UPDATE bookings SET guest_type = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2",
            [pricing.guestType, booking.id]
        );

        await client.query(
            "DELETE FROM booking_room_charge_snapshots WHERE booking_id = $1",
            [booking.id]
        );
        for (const charge of bookingUnitCharges) {
            await client.query(
                `
                INSERT INTO booking_room_charge_snapshots (
                    booking_id, room_id, bed_id, daily_rate, stay_amount
                )
                VALUES ($1, $2, $3, $4, $5)
                `,
                [booking.id, charge.roomId, charge.bedId, charge.dailyRate, charge.stayAmount]
            );
        }

        await client.query(
            `
            INSERT INTO booking_workflow_progress (
                booking_id,
                current_step,
                progress_data,
                updated_by,
                updated_at
            )
            VALUES (
                $1,
                'BOOKING_CONFIRMATION',
                jsonb_build_object(
                    'guest_type', $2::TEXT,
                    'dm_bed_rate_details', $4::JSONB,
                    'dm_guest_types', $5::JSONB
                ),
                $3,
                CURRENT_TIMESTAMP
            )
            ON CONFLICT (booking_id)
            DO UPDATE SET
                current_step = 'BOOKING_CONFIRMATION',
                progress_data =
                    booking_workflow_progress.progress_data ||
                    jsonb_build_object(
                        'guest_type', $2::TEXT,
                        'dm_bed_rate_details', $4::JSONB,
                        'dm_guest_types', $5::JSONB
                    ),
                updated_by = EXCLUDED.updated_by,
                updated_at = CURRENT_TIMESTAMP
            `,
            [
                booking.id,
                pricing.guestType,
                userId,
                JSON.stringify(dmBedRateDetails),
                JSON.stringify(bedGuestTypes),
            ]
        );

        await client.query("COMMIT");

        return res.status(200).json({
            success: true,
            pricing: {
                ...savedPricing.rows[0],
                dmBedRateDetails,
            },
        });
    } catch (error) {
        await client.query("ROLLBACK");
        if (error instanceof BookingPricingInputError) {
            return res.status(400).json({
                success: false,
                message: error.message,
            });
        }

        console.error("Booking pricing calculation error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to calculate and save booking pricing.",
        });
    } finally {
        client.release();
    }
});

router.post(
    "/family-profiles/applicant-draft",
    bookingDocumentUpload.any(),
    async (req, res) => {
        if (!canManageFamilyProfiles(req)) {
            return res.status(403).json({
                success: false,
                message: "Only an ADMIN or Receptionist can save applicant drafts.",
            });
        }

        let payload: Record<string, unknown>;
        try {
            payload = typeof req.body?.applicant_profile === "string"
                ? JSON.parse(req.body.applicant_profile)
                : req.body ?? {};
        } catch {
            return res.status(400).json({
                success: false,
                message: "Applicant draft data is invalid.",
            });
        }

        const applicantType = String(payload.applicant_type ?? "").trim().toUpperCase();
        const serviceNumber = normalizeServiceNumber(payload.service_number);
        const rank = String(payload.rank ?? "").trim();
        const fullName = String(payload.full_name ?? "").trim();
        const mobileNumber = String(payload.mobile_number ?? "").trim();
        const aadhaarNumber = String(payload.aadhaar_number ?? "").trim();
        const email = String(payload.email ?? "").trim();
        const address = String(payload.address ?? "").trim();

        const governmentApplicant = applicantType === "GOVT_EMPLOYEE";
        if (
            !["EX_SERVICEMAN", "WIDOW", "SERVING", "GOVT_EMPLOYEE", "CIVILIAN"].includes(applicantType) ||
            (!governmentApplicant && (!serviceNumber || serviceNumber.length > 100)) ||
            (!governmentApplicant && !rank) ||
            !fullName ||
            !/^\d{10}$/.test(mobileNumber) ||
            !/^\d{12}$/.test(aadhaarNumber) ||
            !address ||
            (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        ) {
            return res.status(400).json({
                success: false,
                message: "Applicant details are incomplete or invalid.",
            });
        }

        let structuredAddress: Record<string, string>;
        try {
            const parsedAddress = parseStructuredAddress(payload.structured_address);
            if (!parsedAddress) throw new Error("Invalid structured address");
            structuredAddress = parsedAddress;
        } catch (error) {
            return res.status(400).json({
                success: false,
                message: error instanceof Error ? error.message : "Invalid applicant address.",
            });
        }

        const files = Array.isArray(req.files) ? req.files as Express.Multer.File[] : [];
        if (files.length > 1) {
            return res.status(400).json({
                success: false,
                message: "Only one applicant document may be uploaded.",
            });
        }
        if (files.length === 1 && !isSupportedDocument(files[0])) {
            return res.status(400).json({
                success: false,
                message: "Applicant document must be a valid PDF, JPEG, or PNG.",
            });
        }
        if (files.length === 0) {
            return res.status(400).json({
                success: false,
                message: "Applicant ID document is required.",
            });
        }

        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            const identity = getApplicantIdentity({
                applicant_type: applicantType,
                service_number: governmentApplicant ? null : serviceNumber,
                rank: governmentApplicant ? "" : rank,
                aadhaar_number: aadhaarNumber,
            }, true);
            const file = files[0];
            const document = file ? {
                contentType: file.mimetype,
                encrypted: encryptBookingDocument(file.buffer, getDocumentEncryptionKey()),
            } : null;
            const profileId = await saveApplicantProfile(
                client,
                identity,
                {
                    full_name: fullName,
                    mobile_number: mobileNumber,
                    address,
                    aadhaar_number: aadhaarNumber,
                    email,
                },
                document,
                req.authUser!.id,
            );
            await client.query(
                "UPDATE service_member_profiles SET structured_address = $2::jsonb WHERE id = $1",
                [profileId, JSON.stringify(structuredAddress)],
            );
            await client.query("COMMIT");
            return res.json({ success: true, profileId });
        } catch (error) {
            await client.query("ROLLBACK");
            if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
                return res.status(409).json({
                    success: false,
                    message: "This applicant identity already exists or conflicts with another saved record.",
                });
            }
            console.error("Applicant draft save error:", error);
            return res.status(500).json({
                success: false,
                message: "Unable to save applicant draft.",
            });
        } finally {
            client.release();
        }
    },
);

router.get("/family-profiles/suggestions", async (req, res) => {
    if (!canManageFamilyProfiles(req)) {
        return res.status(403).json({
            success: false,
            message: "Only an ADMIN or Receptionist can search saved family profiles.",
        });
    }

    const prefix = normalizeServiceNumber(req.query.service_number);
    if (!prefix) {
        return res.json({ success: true, serviceNumbers: [] });
    }
    if (prefix.length > 100) {
        return res.status(400).json({
            success: false,
            message: "The Army/Service Number search is too long.",
        });
    }

    res.set("Cache-Control", "no-store");
    try {
        const result = await pool.query(
            `
            SELECT service_number
            FROM service_member_profiles
            WHERE LEFT(service_number, LENGTH($1)) = $1
            ORDER BY service_number
            LIMIT 10
            `,
            [prefix]
        );
        return res.json({
            success: true,
            serviceNumbers: result.rows.map((row) => row.service_number),
        });
    } catch (error) {
        console.error("Family profile suggestion search error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to retrieve matching Service Numbers.",
        });
    }
});

const findApplicantProfile: RequestHandler = async (req, res) => {
    if (!canManageFamilyProfiles(req)) {
        return res.status(403).json({
            success: false,
            message: "Only an ADMIN or Receptionist can search saved family profiles.",
        });
    }
    res.set("Cache-Control", "no-store");

    const byAadhaar = req.method === "POST";
    const serviceNumber = byAadhaar ? null : normalizeServiceNumber(req.query.service_number);
    const aadhaar = byAadhaar ? String(req.body?.aadhaar_number ?? "").trim() : null;
    if (byAadhaar ? !/^\d{12}$/.test(aadhaar ?? "") : !serviceNumber || serviceNumber.length > 100) {
        return res.status(400).json({
            success: false,
            message: byAadhaar ? "A valid 12-digit Aadhaar number is required." : "A valid Service / Registration No. is required.",
        });
    }

    try {
        const memberResult = await pool.query(
            `
            SELECT
                id,
                service_number,
                rank,
                full_name,
                mobile_number,
                email,
                address,
                structured_address,
                aadhaar_number,
                document_content_type IS NOT NULL AS has_document
            FROM service_member_profiles
            WHERE service_number = $1 OR ($1::text IS NULL AND aadhaar_number = $2)
            ORDER BY (service_number IS NULL) DESC, updated_at DESC, id
            LIMIT 1
            `,
            [serviceNumber, aadhaar]
        );
        if (memberResult.rowCount === 0) {
            return res.json({
                success: true,
                found: false,
                serviceMember: null,
                guests: [],
            });
        }

        const member = memberResult.rows[0];
        const guestResult = byAadhaar && member.service_number !== null ? { rows: [] } : await pool.query(
            `
            SELECT
                profile.id,
                profile.guest_name,
                profile.gender,
                profile.guest_category,
                profile.relationship,
                profile.mobile_number,
                profile.address,
                profile.aadhaar_number,
                profile.relationship_proof_type,
                profile.relationship_proof_number,
                profile.document_content_type IS NOT NULL AS has_document,
                COALESCE(frequency.visit_count, 0) AS visit_count
            FROM service_member_guest_profiles profile
            LEFT JOIN LATERAL (
                SELECT
                    COUNT(DISTINCT bg.booking_id)::INTEGER AS visit_count,
                    MAX(booking.created_at) AS latest_visit
                FROM booking_guests bg
                INNER JOIN guests guest ON guest.id = bg.guest_id
                INNER JOIN bookings booking ON booking.id = bg.booking_id
                WHERE
                    (NULLIF(profile.aadhaar_number, '') IS NOT NULL
                        AND guest.aadhaar_number = profile.aadhaar_number)
                    OR
                    (NULLIF(profile.aadhaar_number, '') IS NULL
                        AND UPPER(BTRIM(guest.guest_name)) = UPPER(BTRIM(profile.guest_name))
                        AND (NULLIF(profile.mobile_number, '') IS NULL
                            OR guest.mobile_number = profile.mobile_number))
            ) frequency ON TRUE
            WHERE profile.service_member_id = $1
            ORDER BY COALESCE(frequency.visit_count, 0) DESC,
                     frequency.latest_visit DESC NULLS LAST,
                     profile.guest_name, profile.id
            `,
            [member.id]
        );

        return res.json({
            success: true,
            found: true,
            serviceMember: byAadhaar ? { ...member, service_number: null, rank: "" } : member,
            guests: guestResult.rows,
        });
    } catch (error) {
        console.error("Family profile lookup error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to retrieve saved family profiles.",
        });
    }
};
router.get("/family-profiles", findApplicantProfile);
router.post("/family-profiles/by-aadhaar", findApplicantProfile);

router.get("/family-profiles/member/:profileId/document", async (req, res) => {
    if (!canManageFamilyProfiles(req)) {
        return res.status(403).json({
            success: false,
            message: "Only an ADMIN or Receptionist can retrieve saved family documents.",
        });
    }

    try {
        const result = await pool.query(
            `
            SELECT
                document_content_type,
                document_encrypted_content,
                document_iv,
                document_auth_tag
            FROM service_member_profiles
            WHERE id = $1
              AND document_content_type IS NOT NULL
            `,
            [req.params.profileId]
        );
        if (result.rowCount === 0) {
            return res.status(404).json({
                success: false,
                message: "Saved booking person's document was not found.",
            });
        }

        const document = result.rows[0];
        const content = decryptBookingDocument(
            document.document_encrypted_content,
            document.document_iv,
            document.document_auth_tag,
            getDocumentEncryptionKey()
        );
        res.set({
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Type": document.document_content_type,
            "Content-Disposition": "inline",
        });
        return res.send(content);
    } catch (error) {
        console.error("Saved booking person document fetch error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to retrieve the saved booking person's document.",
        });
    }
});

router.put("/family-profiles/:profileId", async (req, res) => {
    if (!canManageFamilyProfiles(req)) {
        return res.status(403).json({
            success: false,
            message: "Only an ADMIN or Receptionist can edit saved family profiles.",
        });
    }

    const {
        guest_name,
        gender,
        guest_category,
        relationship,
        mobile_number,
        address,
        aadhaar_number,
        relationship_proof_type,
        relationship_proof_number,
    } = req.body ?? {};
    const normalizedGender = String(gender ?? "").trim().toUpperCase();
    const normalizedCategory = String(guest_category ?? "").trim().toUpperCase();
    const normalizedRelationship = String(relationship ?? "").trim().toUpperCase();
    const normalizedAadhaar = String(aadhaar_number ?? "").trim();

    if (
        typeof guest_name !== "string" ||
        !guest_name.trim() ||
        !["MALE", "FEMALE"].includes(normalizedGender) ||
        !["MALE", "FEMALE", "CHILD", "GUEST"].includes(normalizedCategory) ||
        !guestRelationships.includes(normalizedRelationship) ||
        !/^\d{10}$/.test(String(mobile_number ?? "")) ||
        !/^\d{12}$/.test(normalizedAadhaar) ||
        (normalizedRelationship !== "SELF" &&
            (
                typeof relationship_proof_type !== "string" ||
                !relationship_proof_type.trim() ||
                typeof relationship_proof_number !== "string" ||
                !relationship_proof_number.trim()
            ))
    ) {
        return res.status(400).json({
            success: false,
            message: "Saved guest details are incomplete or invalid.",
        });
    }

    try {
        const result = await pool.query(
            `
            UPDATE service_member_guest_profiles
            SET
                identity_key = 'AADHAAR:' || $2,
                guest_name = $3,
                gender = $4,
                guest_category = $5,
                relationship = $6,
                mobile_number = $7,
                address = $8,
                aadhaar_number = $2,
                relationship_proof_type = $9,
                relationship_proof_number = $10,
                updated_by = $11,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $1
            RETURNING id
            `,
            [
                req.params.profileId,
                normalizedAadhaar,
                guest_name.trim(),
                normalizedGender,
                normalizedCategory,
                normalizedRelationship,
                String(mobile_number),
                typeof address === "string" ? address.trim() : null,
                normalizedRelationship === "SELF" ? null : relationship_proof_type.trim(),
                normalizedRelationship === "SELF" ? null : relationship_proof_number.trim(),
                req.authUser?.id,
            ]
        );
        if (result.rowCount === 0) {
            return res.status(404).json({
                success: false,
                message: "Saved guest profile was not found.",
            });
        }
        return res.json({ success: true });
    } catch (error) {
        if (
            typeof error === "object" &&
            error !== null &&
            "code" in error &&
            error.code === "23505"
        ) {
            return res.status(409).json({
                success: false,
                message: "Another saved guest under this Service Number already uses that Aadhaar number.",
            });
        }
        console.error("Family profile update error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to update the saved guest profile.",
        });
    }
});

router.put(
    "/family-profiles/:profileId/document",
    (req, res, next) => {
        familyProfileDocumentUpload(req, res, (error: unknown) => {
            if (error instanceof multer.MulterError) {
                return res.status(
                    error.code === "LIMIT_FILE_SIZE" ? 413 : 400
                ).json({
                    success: false,
                    message: error.code === "LIMIT_FILE_SIZE"
                        ? "Each uploaded document must be 5 MB or smaller."
                        : "The document upload request is invalid.",
                });
            }
            if (error) {
                return next(error);
            }
            return next();
        });
    },
    async (req, res) => {
        if (!canManageFamilyProfiles(req)) {
            return res.status(403).json({
                success: false,
                message: "Only an ADMIN or Receptionist can replace saved guest documents.",
            });
        }

        const file = req.file;
        if (!file || !isSupportedDocument(file)) {
            return res.status(400).json({
                success: false,
                message: "Upload a valid PDF, JPEG, or PNG document.",
            });
        }

        try {
            const encrypted = encryptBookingDocument(
                file.buffer,
                getDocumentEncryptionKey()
            );
            const result = await pool.query(
                `
                UPDATE service_member_guest_profiles
                SET
                    document_content_type = $2,
                    document_encrypted_content = $3,
                    document_iv = $4,
                    document_auth_tag = $5,
                    updated_by = $6,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = $1
                RETURNING id
                `,
                [
                    req.params.profileId,
                    file.mimetype,
                    encrypted.encryptedContent,
                    encrypted.iv,
                    encrypted.authTag,
                    req.authUser?.id,
                ]
            );
            if (result.rowCount === 0) {
                return res.status(404).json({
                    success: false,
                    message: "Saved guest profile was not found.",
                });
            }
            return res.json({ success: true });
        } catch (error) {
            console.error("Family profile document update error:", error);
            return res.status(500).json({
                success: false,
                message: "Unable to replace the saved guest document.",
            });
        }
    }
);

router.get("/family-profiles/:profileId/document", async (req, res) => {
    if (!canManageFamilyProfiles(req)) {
        return res.status(403).json({
            success: false,
            message: "Only an ADMIN or Receptionist can retrieve saved guest documents.",
        });
    }

    try {
        const result = await pool.query(
            `
            SELECT
                document_content_type,
                document_encrypted_content,
                document_iv,
                document_auth_tag
            FROM service_member_guest_profiles
            WHERE id = $1
              AND document_content_type IS NOT NULL
            `,
            [req.params.profileId]
        );
        if (result.rowCount === 0) {
            return res.status(404).json({
                success: false,
                message: "Saved guest document was not found.",
            });
        }
        const document = result.rows[0];
        const content = decryptBookingDocument(
            document.document_encrypted_content,
            document.document_iv,
            document.document_auth_tag,
            getDocumentEncryptionKey()
        );
        res.set({
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Type": document.document_content_type,
            "Content-Disposition": "inline",
        });
        return res.send(content);
    } catch (error) {
        console.error("Family profile document fetch error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to retrieve the saved guest document.",
        });
    }
});

router.delete("/family-profiles/:profileId", async (req, res) => {
    if (!canManageFamilyProfiles(req)) {
        return res.status(403).json({
            success: false,
            message: "Only an ADMIN or Receptionist can delete saved guest profiles.",
        });
    }

    try {
        const result = await pool.query(
            "DELETE FROM service_member_guest_profiles WHERE id = $1 RETURNING id",
            [req.params.profileId]
        );
        if (result.rowCount === 0) {
            return res.status(404).json({
                success: false,
                message: "Saved guest profile was not found.",
            });
        }
        return res.json({
            success: true,
            message: "Saved profile removed. Historical bookings and their documents are unchanged.",
        });
    } catch (error) {
        console.error("Family profile delete error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to delete the saved guest profile.",
        });
    }
});

router.get("/:bookingId/documents", async (req, res) => {
    const userId = req.authUser?.id;
    if (!userId) {
        return res.status(401).json({
            success: false,
            message: "Authentication is required.",
        });
    }

    try {
        const result = await pool.query(
            `
            SELECT
                d.id,
                d.person_type,
                d.guest_id,
                d.content_type,
                d.created_at,
                COALESCE(g.guest_name, sm.full_name) AS person_name
            FROM booking_documents d
            INNER JOIN bookings b ON b.id = d.booking_id
            LEFT JOIN guests g ON g.id = d.guest_id
            LEFT JOIN booking_service_members sm
                ON sm.booking_id = d.booking_id
               AND d.person_type = 'BOOKING_PERSON'
            WHERE d.booking_id = $1
              AND (
                b.created_by = $2
                OR $3 = 'ADMIN'
              OR $3 = 'RECEPTIONIST'
              )
            ORDER BY d.created_at, d.id
            `,
            [req.params.bookingId, userId, req.authUser?.role]
        );
        if (result.rowCount === 0) {
            const bookingResult = await pool.query(
                "SELECT id FROM bookings WHERE id = $1",
                [req.params.bookingId]
            );
            if (bookingResult.rowCount === 0) {
                return res.status(404).json({
                    success: false,
                    message: "Booking was not found.",
                });
            }
            const ownerResult = await pool.query(
                "SELECT created_by FROM bookings WHERE id = $1",
                [req.params.bookingId]
            );
            if (
                ownerResult.rows[0]?.created_by !== userId &&
                req.authUser?.role !== "ADMIN"
            ) {
                return res.status(403).json({
                    success: false,
                    message: "You are not authorized to access these documents.",
                });
            }
        }
        return res.json({ success: true, documents: result.rows });
    } catch (error) {
        console.error("Booking document list error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to list booking documents.",
        });
    }
});

router.get("/:bookingId/documents/:documentId", async (req, res) => {
    const userId = req.authUser?.id;
    if (!userId) {
        return res.status(401).json({
            success: false,
            message: "Authentication is required.",
        });
    }

    try {
        const result = await pool.query(
            `
            SELECT
                d.content_type,
                d.encrypted_content,
                d.iv,
                d.auth_tag,
                b.created_by
            FROM booking_documents d
            INNER JOIN bookings b ON b.id = d.booking_id
            WHERE d.id = $1
              AND d.booking_id = $2
            `,
            [req.params.documentId, req.params.bookingId]
        );
        if (result.rowCount === 0) {
            return res.status(404).json({
                success: false,
                message: "Booking document was not found.",
            });
        }

        const document = result.rows[0];
        if (
            document.created_by !== userId &&
            req.authUser?.role !== "ADMIN" &&
            req.authUser?.role !== "RECEPTIONIST"
        ) {
            return res.status(403).json({
                success: false,
                message: "You are not authorized to download this document.",
            });
        }

        const content = decryptBookingDocument(
            document.encrypted_content,
            document.iv,
            document.auth_tag,
            getDocumentEncryptionKey()
        );
        const extension =
            document.content_type === "application/pdf"
                ? "pdf"
                : document.content_type === "image/png"
                    ? "png"
                    : "jpg";
        res.set({
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Type": document.content_type,
            "Content-Disposition":
                `attachment; filename="booking-document.${extension}"`,
        });
        return res.send(content);
    } catch (error) {
        console.error("Booking document download error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to download the booking document.",
        });
    }
});

export default router;
