import {
  useEffect,
  useState,
} from "react";

import "../App.css";
import { apiFetch } from "../api";
import CheckIn from "./CheckIn";
import CheckOut from "./CheckOut";

import type {
  AccommodationCategory,
} from "../App";

import { useLanguage } from "../i18n/LanguageContext";

/* =================================
   CONSTANTS
================================== */

const relationshipOptions = [
  "SELF",
  "WIFE",
  "CHILD",
  "GUEST",
] as const;

const relationshipProofOptions = [
  "DEPARTMENT CARD",
  "AADHAAR CARD",
  "PAN CARD",
  "DEPENDENT CARD",
  "WIDOW CARD",
  "CANTEEN CARD",
  "ECHS CARD",
];

const STANDARD_CHECK_IN_TIME = "13:00";

function BookingDocumentPreview({
  file,
  label,
}: {
  file: File;
  label: string;
}) {
  const [previewUrl, setPreviewUrl] = useState("");

  useEffect(() => {
    if (!file.type.startsWith("image/")) {
      setPreviewUrl("");
      return;
    }

    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  if (!previewUrl) {
    return null;
  }

  return (
    <div className="booking-document-preview">
      <small>{label}</small>
      <img src={previewUrl} alt={label} />
    </div>
  );
}

/* =================================
   TYPES
================================== */

export interface Guest {
  id?: string;
  familyProfileId?: string;
  hasSavedDocument?: boolean;

  name: string;
  gender: string;
  actualGender: string;

  relationship: string;

  mobile: string;
  address: string;

  relationshipProofType: string;

  relationshipProofNumber: string;

  aadhaar: string;

  age?: number | string | null;
  email?: string;

  document?: File | null;
}

export interface DirectBookingDetails {
  roomType: "ROOM" | "BED";
  roomId: string;
  bedIds: Record<string, string>;
  guestType: "ESM" | "SERVING" | "CIVILIAN";
  guestTypesByIndex?: Array<DirectBookingDetails["guestType"]>;
  roomIdsByIndex?: string[];
  requiresAuthorityApproval?: boolean;
  paymentMethod: "CASH" | "UPI" | "CHEQUE";
  paymentReceived: boolean;
  transactionNumber: string;
  roomCategory: string;
}

interface SavedGuestProfile {
  id: string;
  guest_name: string;
  gender: string;
  guest_category: string;
  relationship: string;
  mobile_number: string;
  address: string | null;
  aadhaar_number: string;
  relationship_proof_type: string | null;
  relationship_proof_number: string | null;
  has_document: boolean;
}

interface GuestProfileEdit {
  id: string;
  guest_name: string;
  gender: string;
  guest_category: string;
  relationship: string;
  mobile_number: string;
  address: string;
  aadhaar_number: string;
  relationship_proof_type: string;
  relationship_proof_number: string;
  has_document: boolean;
}

interface SavedServiceMemberProfile {
  id: string;
  service_number: string;
  rank: string;
  full_name: string;
  mobile_number: string;
  address: string;
  structured_address?: BookingDraft["serviceman"]["structuredAddress"];
  aadhaar_number: string;
  has_document: boolean;
}

interface DirectRoomOption {
  id: string;
  room_number: string;
  category_name: string;
  total_beds: number;
  room_capacity?: number | null;
  bed_capacity?: number | null;
  can_book?: boolean;
  can_approve?: boolean;
  is_other_authority_room?: boolean;
  current_status?: string;
  is_under_maintenance?: boolean;
  available_beds?: number;
  esm_room_rate?: number | null;
  serving_room_rate?: number | null;
  civilian_room_rate?: number | null;
}

interface DirectBedOption {
  id: string;
  bed_number: number;
  bed_status: string;
}

/* =================================
   BOOKING DRAFT
================================== */

export interface BookingDraft {
  id?: string;

  category: AccommodationCategory;

  bookingType:
    | "CURRENT"
    | "ADVANCE";

  serviceman: {
    number: string;
    rank: string;
    name: string;
    mobile: string;
    address: string;
    structuredAddress?: {
      pincode: string;
      locality: string;
      taluka: string;
      district: string;
      state: string;
      postalRecordId: string;
    } | null;
    aadhaar: string;
    applicantType?: string;
    email?: string;
    document?: File | null;
  };

  guests: Guest[];

  checkIn: string;

  checkOut: string;

}

/* =================================
   PROPS
================================== */

interface BookingProps {
  category: AccommodationCategory;
  initialBooking?: BookingDraft | null;

  officerName: string;

  userId: string;

  role: string;
  receptionistDirect?: boolean;
  onOpenLegacyDashboard?: () => void;

  onBack: () => void;

  onContinue: (
    booking: BookingDraft
  ) => void;
  onDirectContinue?: (
    booking: BookingDraft,
    details: DirectBookingDetails
  ) => void;
}

/* =================================
   DATE HELPERS
================================== */

const getTodayDate = (): string => {
  const now = new Date();

  const year =
    now.getFullYear();

  const month =
    String(
      now.getMonth() + 1
    ).padStart(
      2,
      "0"
    );

  const day =
    String(
      now.getDate()
    ).padStart(
      2,
      "0"
    );

  return `${year}-${month}-${day}`;
};

const getTomorrowDate = (): string => {
  const tomorrow =
    new Date();

  tomorrow.setDate(
    tomorrow.getDate() + 1
  );

  const year =
    tomorrow.getFullYear();

  const month =
    String(
      tomorrow.getMonth() + 1
    ).padStart(
      2,
      "0"
    );

  const day =
    String(
      tomorrow.getDate()
    ).padStart(
      2,
      "0"
    );

  return `${year}-${month}-${day}`;
};

const createDateTime = (
  date: string,
  time: string
): string => {
  return `${date}T${time}`;
};

const getDatePart = (
  value: string
): string => {
  if (!value) {
    return "";
  }

  return value.slice(
    0,
    10
  );
};

const getTimePart = (
  value: string | undefined,
  fallback = "13:00"
): string => {
  const time = value?.includes("T")
    ? value.slice(11, 16)
    : "";
  return /^\d{2}:\d{2}$/.test(time) ? time : fallback;
};

/* =================================
   EMPTY GUEST
================================== */

const createEmptyGuest =
  (): Guest => ({
    id: undefined,

    name: "",

    gender: "",
    actualGender: "",

    relationship: "",

    mobile: "",
    address: "",

    relationshipProofType: "",

    relationshipProofNumber: "",

    aadhaar: "",

    document: null,
  });

/* =================================
   COMPONENT
================================== */

function Booking({
  category,
  initialBooking,
  officerName,
  userId,
  role,
  receptionistDirect = false,
  onOpenLegacyDashboard,
  onBack,
  onContinue,
  onDirectContinue,
}: BookingProps) {

  const {
    language,
    setLanguage,
  } = useLanguage();

  const isMarathi =
    language === "mr";

  /* =================================
     TRANSLATION HELPER
  ================================== */

  const tr = (
    english: string,
    marathi: string
  ) =>
    isMarathi
      ? marathi
      : english;

  /* =================================
     CURRENT DATE
  ================================== */

  const today =
    getTodayDate();

  const tomorrow =
    getTomorrowDate();

  /* =================================
     BOOKING TYPE
  ================================== */

  const [
    bookingType,
    setBookingType,
  ] = useState<
    "CURRENT" | "ADVANCE"
  >(initialBooking?.bookingType ?? "CURRENT");

  /* =================================
     SERVICEMAN
  ================================== */

  const [
    serviceman,
    setServiceman,
  ] = useState<BookingDraft["serviceman"]>(
    initialBooking?.serviceman ?? {
      number: "",
      rank: "",
      name: "",
      mobile: "",
      address: "",
      aadhaar: "",
      document: null,
    }
  );

  /* =================================
     GUEST COUNT
  ================================== */

  const [
    guestCount,
    setGuestCount,
  ] = useState(initialBooking?.guests.length ?? 1);
  const [guestCountInput, setGuestCountInput] = useState(
    String(initialBooking?.guests.length ?? 1)
  );

  /* =================================
     GUESTS
  ================================== */

  const [
    guests,
    setGuests,
  ] = useState<Guest[]>(
    initialBooking?.guests ?? [createEmptyGuest()]
  );
  const [savedMemberProfile, setSavedMemberProfile] =
    useState<SavedServiceMemberProfile | null>(null);
  const [savedGuestProfiles, setSavedGuestProfiles] =
    useState<SavedGuestProfile[]>([]);
  const [familyProfileSearch, setFamilyProfileSearch] = useState<
    "idle" | "loading" | "loaded"
  >("idle");
  const [serviceNumberSuggestions, setServiceNumberSuggestions] = useState<string[]>([]);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(-1);
  const [familyProfileEdit, setFamilyProfileEdit] =
    useState<GuestProfileEdit | null>(null);
  const [familyProfileDocument, setFamilyProfileDocument] =
    useState<File | null>(null);
  const canManageFamilyProfiles = ["ADMIN", "RECEPTIONIST"].includes(
    role.toUpperCase()
  );
  const [directRooms, setDirectRooms] = useState<DirectRoomOption[]>([]);
  const [directBeds, setDirectBeds] = useState<DirectBedOption[]>([]);
  const [directRoomType, setDirectRoomType] =
    useState<DirectBookingDetails["roomType"]>("ROOM");
  const [directRoomId, setDirectRoomId] = useState("");
  const [directBedIds, setDirectBedIds] = useState<Record<string, string>>({});
  const [directGuestType, setDirectGuestType] =
    useState<DirectBookingDetails["guestType"]>("ESM");
  const [directPaymentMethod, setDirectPaymentMethod] =
    useState<DirectBookingDetails["paymentMethod"]>("CASH");
  const [directPaymentReceived, setDirectPaymentReceived] = useState(true);
  const [directTransactionNumber, setDirectTransactionNumber] = useState("");
  const [showInlineCheckIn, setShowInlineCheckIn] = useState(false);
  const [showInlineCheckOut, setShowInlineCheckOut] = useState(false);
  const [checkIn, setCheckIn] = useState(
    initialBooking?.checkIn ?? createDateTime(today, STANDARD_CHECK_IN_TIME)
  );
  const [checkInTime, setCheckInTime] = useState(
    getTimePart(initialBooking?.checkIn)
  );
  const [checkOut, setCheckOut] = useState(initialBooking?.checkOut ?? "");
  const [checkOutTime, setCheckOutTime] = useState(
    getTimePart(initialBooking?.checkOut)
  );

  useEffect(() => {
    if (!receptionistDirect) {
      return;
    }

    const startDate = getDatePart(checkIn);
    const endDate = getDatePart(checkOut) || (() => {
      const next = new Date(`${startDate}T12:00:00`);
      next.setDate(next.getDate() + 1);
      return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-${String(next.getDate()).padStart(2, "0")}`;
    })();
    if (!startDate || !endDate || endDate < startDate) {
      setDirectRooms([]);
      return;
    }

    let cancelled = false;
    const loadDirectRooms = async () => {
      try {
        const query = `check_in_date=${encodeURIComponent(startDate)}&expected_check_out_date=${encodeURIComponent(endDate)}`;
        const [roomResponse, capacityResponse] = await Promise.all([
          apiFetch(`http://localhost:5000/api/rooms?${query}`, { cache: "no-store" }),
          apiFetch("http://localhost:5000/api/rooms/capacities", { cache: "no-store" }),
        ]);
        const [roomData, capacityData] = await Promise.all([
          roomResponse.json(),
          capacityResponse.json(),
        ]);
        if (!roomResponse.ok || !capacityResponse.ok) {
          throw new Error(
            roomData.message || capacityData.message ||
              "Unable to load available rooms."
          );
        }

        const capacities = new Map<string, Record<string, number | null>>(
          (capacityData.capacities ?? []).map((item: Record<string, unknown>) => [
            String(item.room_id),
            {
              room_capacity: item.room_capacity == null ? null : Number(item.room_capacity),
              bed_capacity: item.bed_capacity == null ? null : Number(item.bed_capacity),
              esm_room_rate: item.esm_room_rate == null ? null : Number(item.esm_room_rate),
              serving_room_rate: item.serving_room_rate == null ? null : Number(item.serving_room_rate),
              civilian_room_rate: item.civilian_room_rate == null ? null : Number(item.civilian_room_rate),
            },
          ])
        );
        const rooms = (roomData.rooms ?? [])
          .filter((room: DirectRoomOption) =>
            room.can_book &&
            room.can_approve &&
            !room.is_other_authority_room &&
            !room.is_under_maintenance &&
            (room.category_name?.toUpperCase() !== "STORE")
          )
          .map((room: DirectRoomOption) => ({
            ...room,
            ...capacities.get(room.id),
          }));
        if (!cancelled) {
          setDirectRooms(rooms);
          if (!rooms.some((room: DirectRoomOption) => room.id === directRoomId)) {
            setDirectRoomId("");
            setDirectBeds([]);
            setDirectBedIds({});
          }
        }
      } catch (error) {
        if (cancelled) {
          return;
        }
        console.error("Receptionist room availability load failed:", error);
        showValidationMessage(
          error instanceof Error
            ? error.message
            : "Unable to load available rooms."
        );
      }
    };

    void loadDirectRooms();
    return () => {
      cancelled = true;
    };
  }, [receptionistDirect, checkIn, checkOut, directRoomId]);

  useEffect(() => {
    if (!receptionistDirect || directRoomType !== "BED" || !directRoomId) {
      setDirectBeds([]);
      return;
    }
    let cancelled = false;
    const query = `check_in_date=${encodeURIComponent(getDatePart(checkIn))}&expected_check_out_date=${encodeURIComponent(getDatePart(checkOut))}`;
    void apiFetch(
      `http://localhost:5000/api/rooms/${directRoomId}/beds?${query}`,
      { cache: "no-store" }
    )
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) {
          throw new Error(data.message || "Unable to load available beds.");
        }
        if (!cancelled) {
          setDirectBeds((data.beds ?? []).filter(
            (bed: DirectBedOption) => bed.bed_status === "AVAILABLE"
          ));
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          console.error("Receptionist bed availability load failed:", error);
          showValidationMessage(
            error instanceof Error
              ? error.message
              : "Unable to load available beds."
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [receptionistDirect, directRoomType, directRoomId, checkIn, checkOut]);

  /* =================================
     DURATION
  ================================== */

  const [checkInError, setCheckInError] = useState("");
  const [checkOutError, setCheckOutError] = useState("");
  const [validationMessage, setValidationMessage] = useState("");
  const [scanningDocumentFor, setScanningDocumentFor] =
    useState<string | null>(null);

  const showValidationMessage = (message: string) => {
    setValidationMessage(message);
  };

  useEffect(() => {
    if (!canManageFamilyProfiles || !suggestionsOpen) {
      return;
    }

    const prefix = serviceman.number.trim();
    if (!prefix) {
      setServiceNumberSuggestions([]);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const response = await apiFetch(
          `http://localhost:5000/api/bookings/family-profiles/suggestions?service_number=${encodeURIComponent(prefix)}`
        );
        const data = await response.json();
        if (!response.ok) {
          throw new Error(data.message || "Unable to retrieve matching Service Numbers.");
        }
        if (!cancelled) {
          setServiceNumberSuggestions(data.serviceNumbers ?? []);
          setActiveSuggestionIndex(-1);
        }
      } catch (error) {
        if (cancelled) {
          return;
        }
        console.error("Service Number suggestions failed:", error);
        setServiceNumberSuggestions([]);
        showValidationMessage(
          error instanceof Error
            ? error.message
            : "Unable to retrieve matching Service Numbers."
        );
      }
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [canManageFamilyProfiles, serviceman.number, suggestionsOpen]);

  const fetchSavedProfileDocument = async (
    profileId: string,
    isServiceMember = false
  ): Promise<File> => {
    const path = isServiceMember
      ? `http://localhost:5000/api/bookings/family-profiles/member/${profileId}/document`
      : `http://localhost:5000/api/bookings/family-profiles/${profileId}/document`;
    const response = await apiFetch(path);
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      throw new Error(
        data?.message || tr(
          "Unable to retrieve the saved ID document.",
          "जतन केलेले ओळखपत्र मिळवता आले नाही."
        )
      );
    }

    const blob = await response.blob();
    const extension = blob.type === "application/pdf"
      ? "pdf"
      : blob.type === "image/png"
      ? "png"
      : "jpg";
    return new File([blob], `saved-document-${profileId}.${extension}`, {
      type: blob.type,
    });
  };

  const searchFamilyProfiles = async (serviceNumberInput = serviceman.number) => {
    const serviceNumber = serviceNumberInput.trim();
    if (!serviceNumber) {
      showValidationMessage(
        tr("Enter the Army/Service Number first.", "प्रथम आर्मी/सर्व्हिस क्रमांक प्रविष्ट करा.")
      );
      return;
    }

    setFamilyProfileSearch("loading");
    setValidationMessage("");
    try {
      const response = await apiFetch(
        `http://localhost:5000/api/bookings/family-profiles?service_number=${encodeURIComponent(serviceNumber)}`
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.message || tr(
          "Unable to search saved family profiles.",
          "जतन केलेले कुटुंब प्रोफाइल शोधता आले नाहीत."
        ));
      }

      const member = data.serviceMember as SavedServiceMemberProfile | null;
      const profiles = (data.guests ?? []) as SavedGuestProfile[];
      setSavedMemberProfile(member);
      setSavedGuestProfiles(profiles);
      setFamilyProfileSearch("loaded");
      setFamilyProfileEdit(null);
      setFamilyProfileDocument(null);

      if (member) {
        setServiceman((current) => ({
          ...current,
          number: member.service_number,
          rank: member.rank,
          name: member.full_name,
          mobile: member.mobile_number ?? "",
          address: member.address ?? "",
          structuredAddress: member.structured_address ?? null,
          aadhaar: member.aadhaar_number ?? "",
        }));
        if (member.has_document) {
          try {
            const document = await fetchSavedProfileDocument(member.id, true);
            setServiceman((current) => ({ ...current, document }));
          } catch (error) {
            console.error("Saved booking person document retrieval failed:", error);
            showValidationMessage(
              error instanceof Error
                ? error.message
                : tr(
                    "Unable to retrieve the saved booking person's ID document.",
                    "जतन केलेले सेवा सदस्याचे ओळखपत्र मिळवता आले नाही."
                  )
            );
          }
        }
      }
    } catch (error) {
      console.error("Family profile search failed:", error);
      setFamilyProfileSearch("idle");
      showValidationMessage(
        error instanceof Error
          ? error.message
          : tr("Unable to search saved family profiles.", "जतन केलेले कुटुंब प्रोफाइल शोधता आले नाहीत.")
      );
    }
  };

  const selectServiceNumberSuggestion = (serviceNumber: string) => {
    setServiceNumberSuggestions([]);
    setSuggestionsOpen(false);
    setActiveSuggestionIndex(-1);
    updateServiceman("number", serviceNumber);
    void searchFamilyProfiles(serviceNumber);
  };

  const toggleSavedGuest = async (
    profile: SavedGuestProfile,
    selected: boolean
  ) => {
    if (!selected) {
      const updated = guests.filter((guest) => guest.familyProfileId !== profile.id);
      setGuests(updated);
      setGuestCount(updated.length);
      setGuestCountInput(String(updated.length));
      return;
    }
    if (guests.some((guest) => guest.familyProfileId === profile.id)) {
      return;
    }

    let document: File | null = null;
    if (profile.has_document) {
      try {
        document = await fetchSavedProfileDocument(profile.id);
      } catch (error) {
        console.error("Saved guest document retrieval failed:", error);
        showValidationMessage(
          error instanceof Error
            ? error.message
            : tr("Unable to retrieve the saved guest document.", "जतन केलेले अतिथीचे ओळखपत्र मिळवता आले नाही.")
        );
      }
    }
    const savedGuest: Guest = {
      familyProfileId: profile.id,
      hasSavedDocument: profile.has_document && Boolean(document),
      name: profile.guest_name,
      gender: profile.guest_category,
      actualGender: profile.gender,
      relationship: profile.relationship,
      mobile: profile.mobile_number ?? "",
      address: profile.address ?? "",
      relationshipProofType: profile.relationship_proof_type ?? "",
      relationshipProofNumber: profile.relationship_proof_number ?? "",
      aadhaar: profile.aadhaar_number ?? "",
      document,
    };
    const matchingGuestIndex = guests.findIndex(
      (item) =>
        item.aadhaar &&
        item.aadhaar === savedGuest.aadhaar
    );
    if (matchingGuestIndex >= 0) {
      const updated = guests.map((item, index) =>
        index === matchingGuestIndex
          ? { ...savedGuest, id: item.id }
          : item
      );
      setGuests(updated);
      setGuestCount(updated.length);
      setGuestCountInput(String(updated.length));
      return;
    }

    const nonEmptyGuests = guests.filter((item) =>
      item.name || item.relationship || item.mobile || item.aadhaar
    );
    const updated = [...nonEmptyGuests, savedGuest];
    setGuests(updated);
    setGuestCount(updated.length);
    setGuestCountInput(String(updated.length));
  };

  const saveGuestProfileEdit = async () => {
    if (!familyProfileEdit) {
      return;
    }
    try {
      const response = await apiFetch(
        `http://localhost:5000/api/bookings/family-profiles/${familyProfileEdit.id}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(familyProfileEdit),
        }
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.message || tr(
          "Unable to update the saved guest profile.",
          "जतन केलेले अतिथी प्रोफाइल अद्ययावत करता आले नाही."
        ));
      }
      if (familyProfileDocument) {
        const formData = new FormData();
        formData.append("document", familyProfileDocument);
        const documentResponse = await apiFetch(
          `http://localhost:5000/api/bookings/family-profiles/${familyProfileEdit.id}/document`,
          { method: "PUT", body: formData }
        );
        const documentData = await documentResponse.json();
        if (!documentResponse.ok) {
          throw new Error(documentData.message || tr(
            "Profile details were saved, but the ID document could not be replaced.",
            "प्रोफाइल माहिती जतन झाली, पण ओळखपत्र बदलता आले नाही."
          ));
        }
      }
      setSavedGuestProfiles((current) =>
        current.map((profile) =>
          profile.id === familyProfileEdit.id
            ? {
                ...profile,
                ...familyProfileEdit,
                has_document: profile.has_document || Boolean(familyProfileDocument),
              }
            : profile
        )
      );
      setGuests((current) =>
        current.map((guest) =>
            guest.familyProfileId === familyProfileEdit.id
              ? {
                  ...guest,
                  name: familyProfileEdit.guest_name,
                  gender: familyProfileEdit.guest_category,
                  actualGender: familyProfileEdit.gender,
                  relationship: familyProfileEdit.relationship,
                  mobile: familyProfileEdit.mobile_number,
                  address: familyProfileEdit.address,
                  aadhaar: familyProfileEdit.aadhaar_number,
                  relationshipProofType: familyProfileEdit.relationship_proof_type,
                  relationshipProofNumber: familyProfileEdit.relationship_proof_number,
                  hasSavedDocument: familyProfileEdit.has_document || Boolean(familyProfileDocument),
                  document: familyProfileDocument ?? guest.document,
                }
              : guest
        )
      );
      setFamilyProfileEdit(null);
      setFamilyProfileDocument(null);
    } catch (error) {
      console.error("Saved guest profile update failed:", error);
      showValidationMessage(
        error instanceof Error
          ? error.message
          : tr("Unable to update the saved guest profile.", "जतन केलेले अतिथी प्रोफाइल अद्ययावत करता आले नाही.")
      );
    }
  };

  const deleteSavedGuestProfile = async (profile: SavedGuestProfile) => {
    if (!window.confirm(tr(
      `Delete ${profile.guest_name} from future saved profiles? Past bookings will remain unchanged.`,
      `${profile.guest_name} चे भविष्यातील जतन केलेले प्रोफाइल हटवायचे? मागील बुकिंग बदलणार नाहीत.`
    ))) {
      return;
    }
    try {
      const response = await apiFetch(
        `http://localhost:5000/api/bookings/family-profiles/${profile.id}`,
        { method: "DELETE" }
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.message || tr(
          "Unable to delete the saved guest profile.",
          "जतन केलेले अतिथी प्रोफाइल हटवता आले नाही."
        ));
      }
      const updatedProfiles = savedGuestProfiles.filter((item) => item.id !== profile.id);
      setSavedGuestProfiles(updatedProfiles);
      const updatedGuests = guests.filter((guest) => guest.familyProfileId !== profile.id);
      setGuests(updatedGuests);
      setGuestCount(updatedGuests.length);
      setGuestCountInput(String(updatedGuests.length));
      setFamilyProfileEdit(null);
    } catch (error) {
      console.error("Saved guest profile deletion failed:", error);
      showValidationMessage(
        error instanceof Error
          ? error.message
          : tr("Unable to delete the saved guest profile.", "जतन केलेले अतिथी प्रोफाइल हटवता आले नाही.")
      );
    }
  };

  const scanDocument = async (target: "booking-person" | number) => {
    const targetKey =
      target === "booking-person" ? target : `occupant-${target}`;
    if (!window.electronAPI?.scanBookingDocument) {
      showValidationMessage(
        tr(
          "Scanning is available only in the Windows desktop app.",
          "स्कॅन करण्याची सुविधा फक्त Windows desktop app मध्ये उपलब्ध आहे."
        )
      );
      return;
    }

    setScanningDocumentFor(targetKey);
    setValidationMessage("");
    try {
      const result = await window.electronAPI.scanBookingDocument();
      if (!result) {
        return;
      }

      const content = new Uint8Array(
        new ArrayBuffer(result.content.byteLength)
      );
      content.set(result.content);
      const file = new File([content.buffer], result.fileName, {
        type: result.mimeType,
      });
      if (file.size > 5 * 1024 * 1024) {
        throw new Error(
          tr(
            "The scanned document must be 5 MB or smaller. Try a lower scan resolution.",
            "स्कॅन केलेला दस्तऐवज ५ MB किंवा त्यापेक्षा कमी असावा. कमी scan resolution वापरून पहा."
          )
        );
      }

      if (target === "booking-person") {
        setServiceman((current) => ({ ...current, document: file }));
      } else {
        setGuests((current) =>
          current.map((guest, index) =>
            index === target
              ? { ...guest, document: file }
              : guest
          )
        );
      }
    } catch (error) {
      console.error("Booking document scan failed:", error);
      showValidationMessage(
        error instanceof Error
          ? error.message
          : tr(
              "Unable to scan the document. Check the scanner connection and try again.",
              "दस्तऐवज स्कॅन करता आला नाही. स्कॅनरचे connection तपासून पुन्हा प्रयत्न करा."
            )
      );
    } finally {
      setScanningDocumentFor(null);
    }
  };


  /* =================================
     CATEGORY LABEL
  ================================== */

  const categoryLabel =
    category === "AC"
      ? "AC"
      : category === "Non-AC"
      ? tr("Non-AC", "नॉन-एसी")
      : category === "Dormitory"
      ? tr("Dormitory", "वसतिगृह")
      : tr("VIP", "व्हीआयपी");
  const selectedDirectRoom = directRooms.find(
    (room) => room.id === directRoomId
  ) ?? null;
  const directStayDays = Math.max(
    1,
    Math.ceil(
      (
        new Date(`${getDatePart(checkOut)}T12:00:00`).getTime() -
        new Date(`${getDatePart(checkIn)}T12:00:00`).getTime()
      ) / 86_400_000
    )
  );
  const directRate = selectedDirectRoom
    ? Number(
        directGuestType === "ESM"
          ? selectedDirectRoom.esm_room_rate
          : directGuestType === "SERVING"
          ? selectedDirectRoom.serving_room_rate
          : selectedDirectRoom.civilian_room_rate
      )
    : 0;
  const directTotal = directRate * directStayDays;

  /* =================================
     LANGUAGE SWITCH
  ================================== */

  const languageSwitcher = (
    <div
      className="language-switcher"
      aria-label="Language selection"
    >
      <button
        type="button"
        className={`language-button ${
          language === "en"
            ? "active"
            : ""
        }`}
        onClick={() =>
          setLanguage("en")
        }
      >
        English
      </button>

      <span className="language-divider">
        |
      </span>

      <button
        type="button"
        className={`language-button ${
          language === "mr"
            ? "active"
            : ""
        }`}
        onClick={() =>
          setLanguage("mr")
        }
      >
        मराठी
      </button>
    </div>
  );

  /* =================================
     BOOKING TYPE CHANGE
  ================================== */

  const handleBookingTypeChange = (
    newType:
      | "CURRENT"
      | "ADVANCE"
  ) => {
    setValidationMessage("");
    setBookingType(
      newType
    );

    if (
      newType ===
      "CURRENT"
    ) {
      setCheckIn(
        createDateTime(
          today,
          checkInTime
        )
      );

      setCheckOut("");
      setCheckInError("");
      setCheckOutError("");

      return;
    }

    setCheckIn(
      createDateTime(
        tomorrow,
        checkInTime
      )
    );

    setCheckOut("");
    setCheckInError("");
    setCheckOutError("");
  };

  /* =================================
     SERVICEMAN UPDATE
  ================================== */

  const updateServiceman = (
    field: keyof typeof serviceman,
    value: string
  ) => {
    const serviceNumberChanged =
      field === "number" &&
      value.trim().toUpperCase() !== serviceman.number.trim().toUpperCase();
    setServiceman(
      (current) => ({
        ...current,
        [field]: value,
        ...(field === "address" && value !== current.address ? { structuredAddress: null } : {}),
        ...(serviceNumberChanged ? { document: null } : {}),
      })
    );
    if (serviceNumberChanged) {
      setSavedMemberProfile(null);
      setSavedGuestProfiles([]);
      setFamilyProfileSearch("idle");
      setFamilyProfileEdit(null);
      setFamilyProfileDocument(null);
      setServiceNumberSuggestions([]);
      setActiveSuggestionIndex(-1);
      const updated = guests.filter((guest) => !guest.familyProfileId);
      setGuests(updated);
      setGuestCount(updated.length);
      setGuestCountInput(String(updated.length));
      return;
    }
    setGuests((current) =>
      current.map((guest) =>
        guest.relationship === "SELF"
          ? {
              ...guest,
              ...(field === "name" ? { name: value } : {}),
              ...(field === "mobile" ? { mobile: value } : {}),
              ...(field === "address" ? { address: value } : {}),
              ...(field === "aadhaar" ? { aadhaar: value } : {}),
            }
          : guest
      )
    );
  };

  /* =================================
     GUEST COUNT CHANGE
  ================================== */

  const handleGuestCountChange = (
    value: string
  ) => {
    setGuestCountInput(value);

    if (!value) {
      return;
    }

    const parsedCount = Number(value);
    if (!Number.isFinite(parsedCount)) {
      return;
    }

    const count =
      Math.max(
        familyProfileSearch === "loaded" ? 0 : 1,
        Math.min(
          10,
          parsedCount
        )
      );

    setGuestCountInput(String(count));
    setGuestCount(
      count
    );

    setGuests(
      (current) => {
        const updated = [
          ...current,
        ];

        while (
          updated.length <
          count
        ) {
          updated.push(
            createEmptyGuest()
          );
        }

        return updated.slice(
          0,
          count
        );
      }
    );
  };

  const handleAddGuest = () => {
    if (guestCount >= 10) {
      return;
    }
    handleGuestCountChange(String(guestCount + 1));
  };

  /* =================================
     GUEST UPDATE
  ================================== */

  const updateGuest = (
    index: number,
    field: keyof Guest,
    value: string
  ) => {
    setGuests(
      (current) =>
        current.map(
          (
            guest,
            guestIndex
          ) => {
            if (
              guestIndex !==
              index
            ) {
              return guest;
            }

            if (field === "gender") {
              const relationshipCategory = ["CHILD", "GUEST"].includes(
                guest.relationship
              )
                ? guest.relationship
                : value;
              return {
                ...guest,
                gender: relationshipCategory,
                actualGender: value,
              };
            }

            if (
              field ===
              "relationship"
            ) {
              if (value === "SELF") {
                return {
                  ...guest,
                  relationship: value,
                  gender: guest.actualGender,
                  name: serviceman.name,
                  mobile: serviceman.mobile,
                  address: serviceman.address,
                  aadhaar: serviceman.aadhaar,
                  relationshipProofType: "",
                  relationshipProofNumber: "",
                };
              }

              return {
                ...guest,

                relationship:
                  value,

                gender: ["CHILD", "GUEST"].includes(value)
                  ? value
                  : guest.actualGender,

                relationshipProofType:
                  "",

                relationshipProofNumber:
                  "",

              };
            }

            return {
              ...guest,
              [field]:
                value,
            };
          }
        )
    );
  };

  /* =================================
     RELATIONSHIP PROOF TYPE
  ================================== */

  const updateRelationshipProofType = (
    index: number,
    value: string
  ) => {
    setGuests(
      (current) =>
        current.map(
          (
            guest,
            guestIndex
          ) =>
            guestIndex ===
            index
              ? {
                  ...guest,

                  relationshipProofType:
                    value,
                }
              : guest
        )
    );
  };

  /* =================================
     RELATIONSHIP PROOF NUMBER
  ================================== */

  const updateRelationshipProofNumber = (
    index: number,
    value: string
  ) => {
    setGuests(
      (current) =>
        current.map(
          (
            guest,
            guestIndex
          ) =>
            guestIndex ===
            index
              ? {
                  ...guest,

                  relationshipProofNumber:
                    value,
                }
              : guest
        )
    );
  };

  /* =================================
     CHECK-IN DATE CHANGE
  ================================== */

  const handleCheckInChange = (
    value: string
  ) => {
    const selectedValue = value
      ? createDateTime(
          getDatePart(value),
          checkInTime
        )
      : "";
    const selectedDate =
      getDatePart(
        selectedValue
      );

    if (
      value &&
      bookingType ===
      "CURRENT" &&
      selectedDate !==
      today
    ) {
      setCheckIn(selectedValue);
      setCheckInError(
        tr(
          `CURRENT booking must start today (${today}).`,
          `CURRENT बुकिंग आजच्या तारखेपासूनच सुरू झाली पाहिजे (${today}).`
        )
      );
      return;
    }

    if (
      value &&
      bookingType ===
      "ADVANCE" &&
      selectedDate <=
      today
    ) {
      setCheckIn(selectedValue);
      setCheckInError(
        tr(
          `ADVANCE booking must start from tomorrow (${tomorrow}) or later.`,
          `ADVANCE बुकिंग उद्यापासून (${tomorrow}) किंवा त्यानंतरची असली पाहिजे.`
        )
      );
      return;
    }

    setCheckIn(selectedValue);
    setCheckInError("");

    if (
      checkOut &&
      getDatePart(checkOut) <
      getDatePart(selectedValue)
    ) {
      setCheckOut("");
      setCheckOutError("");
    }
  };

  /* =================================
     CHECK-OUT DATE CHANGE
  ================================== */

  const handleCheckOutChange = (
    value: string
  ) => {
    const selectedValue = value
      ? createDateTime(
          getDatePart(value),
          checkOutTime
        )
      : "";

    if (
      selectedValue &&
      checkIn &&
      getDatePart(selectedValue) <
      getDatePart(checkIn)
    ) {
      setCheckOut(selectedValue);
      setCheckOutError(
        tr(
          "Check-out date cannot be before check-in date.",
          "चेक-आउटची तारीख चेक-इनच्या तारखेच्या आधीची असू शकत नाही."
        )
      );
      return;
    }

    setCheckOut(selectedValue);
    setCheckOutError("");
  };

  /* =================================
     FORM VALIDATION
  ================================== */

  const validateForm = () => {

    if (guests.length === 0) {
      showValidationMessage(
        tr(
          "Select at least one saved guest or add a guest to the booking.",
          "किमान एक जतन केलेला अतिथी निवडा किंवा बुकिंगमध्ये अतिथी जोडा."
        )
      );
      return false;
    }

    if (
      !serviceman.number ||
      !serviceman.rank ||
      !serviceman.name ||
      !serviceman.mobile ||
      !serviceman.address ||
      (!serviceman.aadhaar && !initialBooking?.id)
    ) {
      showValidationMessage(
        tr(
          "Please complete all Serving / Ex-Servicemen details.",
          "कृपया सेवा बजावत असलेले / माजी सैनिक यांची सर्व माहिती पूर्ण करा."
        )
      );

      return false;
    }

    if (!/^\d{10}$/.test(serviceman.mobile)) {
      showValidationMessage(
        tr(
          "The booking person's mobile number must contain exactly 10 digits.",
          "बुकिंग व्यक्तीचा मोबाईल क्रमांक नेमका १० अंकांचा असावा."
        )
      );
      return false;
    }

    if (!serviceman.document && !initialBooking?.id) {
      showValidationMessage(
        tr(
          "Please upload the booking person's ID document.",
          "कृपया बुकिंग व्यक्तीचे ओळखपत्र अपलोड करा."
        )
      );
      return false;
    }

    if (
      serviceman.aadhaar &&
      !/^\d{12}$/.test(serviceman.aadhaar)
    ) {
      showValidationMessage(tr(
        "The booking person's Aadhaar number must contain exactly 12 digits.",
        "बुकिंग व्यक्तीचा आधार क्रमांक नेमका १२ अंकांचा असावा."
      ));
      return false;
    }

    if (
      !checkIn ||
      !checkOut ||
      !checkInTime ||
      !checkOutTime
    ) {
      showValidationMessage(
        tr(
          "Please enter check-in and check-out dates.",
          "कृपया चेक-इन आणि चेक-आउटच्या तारखा प्रविष्ट करा."
        )
      );

      return false;
    }

    const selectedCheckInDate =
      getDatePart(
        checkIn
      );

    const selectedCheckOutDate =
      getDatePart(
        checkOut
      );

    if (
      bookingType ===
      "CURRENT" &&
      selectedCheckInDate !==
      today
    ) {
      showValidationMessage(
        tr(
          `CURRENT booking must start today (${today}).`,
          `CURRENT बुकिंग आजच्या तारखेपासूनच सुरू झाली पाहिजे (${today}).`
        )
      );

      return false;
    }

    if (
      bookingType ===
      "ADVANCE" &&
      selectedCheckInDate <=
      today
    ) {
      showValidationMessage(
        tr(
          `ADVANCE booking must start from tomorrow (${tomorrow}) or later.`,
          `ADVANCE बुकिंग उद्यापासून (${tomorrow}) किंवा त्यानंतरची असली पाहिजे.`
        )
      );

      return false;
    }

    if (
      !selectedCheckOutDate
    ) {
      showValidationMessage(
        tr(
          "Please enter a valid check-out date.",
          "कृपया वैध चेक-आउट तारीख प्रविष्ट करा."
        )
      );

      return false;
    }

    if (selectedCheckOutDate < selectedCheckInDate) {
      showValidationMessage(
        tr(
          "Check-out date cannot be before check-in date.",
          "चेक-आउटची तारीख चेक-इनच्या तारखेच्या आधीची असू शकत नाही."
        )
      );

      return false;
    }

    if (receptionistDirect) {
      if (!serviceman.applicantType) {
        showValidationMessage(
          tr("Select the applicant type.", "अर्जदाराचा प्रकार निवडा.")
        );
        return false;
      }
      if (
        guests.some((guest) =>
          guest.age === "" ||
          guest.age === null ||
          guest.age === undefined ||
          !Number.isInteger(Number(guest.age)) ||
          Number(guest.age) < 0 ||
          Number(guest.age) > 130
        )
      ) {
        showValidationMessage(
          tr("Enter a valid age for every occupant.", "प्रत्येक अतिथीसाठी वैध वय प्रविष्ट करा.")
        );
        return false;
      }
      if (!selectedDirectRoom) {
        showValidationMessage(
          tr("Select an available room or bed.", "उपलब्ध खोली किंवा बेड निवडा.")
        );
        return false;
      }
      const roomCapacity = Number(
        selectedDirectRoom.room_capacity ??
          selectedDirectRoom.bed_capacity ??
          selectedDirectRoom.total_beds
      );
      if (Number.isFinite(roomCapacity) && guests.length > roomCapacity) {
        showValidationMessage(
          tr(
            `This room can accommodate up to ${roomCapacity} guests.`,
            `या खोलीत जास्तीत जास्त ${roomCapacity} अतिथी राहू शकतात.`
          )
        );
        return false;
      }
      if (
        directRoomType === "BED" &&
        guests.some((_, index) => !directBedIds[String(index)])
      ) {
        showValidationMessage(
          tr("Select a separate available bed for each occupant.", "प्रत्येक अतिथीसाठी स्वतंत्र उपलब्ध बेड निवडा.")
        );
        return false;
      }
      if (!(directRate > 0) || !Number.isFinite(directTotal)) {
        showValidationMessage(
          tr("No valid rate is configured for this room and guest type.", "या खोलीसाठी आणि अतिथी प्रकारासाठी वैध दर उपलब्ध नाही.")
        );
        return false;
      }
      if (
        !directPaymentReceived
      ) {
        showValidationMessage(
          tr("Payment must be received before a direct booking can be completed.", "थेट बुकिंग पूर्ण करण्यापूर्वी पेमेंट प्राप्त झालेले असणे आवश्यक आहे.")
        );
        return false;
      }
      if (
        directPaymentMethod !== "CASH" &&
        !directTransactionNumber.trim()
      ) {
        showValidationMessage(
          tr("Enter the payment transaction or cheque number.", "पेमेंट व्यवहार किंवा धनादेश क्रमांक प्रविष्ट करा.")
        );
        return false;
      }
    }

    for (
      let i = 0;
      i < guests.length;
      i++
    ) {
      const guest =
        guests[i];

      if (!guest.gender) {
        showValidationMessage(
          tr(
            `Please select a gender for Guest ${i + 1}.`,
            `कृपया अतिथी ${i + 1} साठी लिंग निवडा.`
          )
        );
        return false;
      }

      if (
        ["CHILD", "GUEST"].includes(guest.gender) &&
        !["MALE", "FEMALE"].includes(guest.actualGender)
      ) {
        showValidationMessage(
          tr(
            `Please select the actual gender for Guest ${i + 1}.`,
            `कृपया अतिथी ${i + 1} साठी वास्तविक लिंग निवडा.`
          )
        );
        return false;
      }

      if (
        !guest.name ||
        !guest.relationship ||
        !guest.mobile ||
        (!guest.aadhaar && !guest.id) ||
        (!guest.document && !guest.id)
      ) {
        showValidationMessage(
          tr(
            `Complete identity details and upload a document for Guest ${i + 1}.`,
            `अतिथी ${i + 1} ची ओळख माहिती पूर्ण करून दस्तऐवज अपलोड करा.`
          )
        );

        return false;
      }

      if (!/^\d{10}$/.test(guest.mobile)) {
        showValidationMessage(tr(
          `Guest ${i + 1} mobile number must contain exactly 10 digits.`,
          `अतिथी ${i + 1} चा मोबाईल क्रमांक नेमका १० अंकांचा असावा.`
        ));
        return false;
      }

      if (
        guest.aadhaar &&
        !/^\d{12}$/.test(guest.aadhaar)
      ) {
        showValidationMessage(tr(
          `Guest ${i + 1} Aadhaar number must contain exactly 12 digits.`,
          `अतिथी ${i + 1} चा आधार क्रमांक नेमका १२ अंकांचा असावा.`
        ));
        return false;
      }

      if (
        guest.relationship !==
          "SELF" &&
        (
          !guest.relationshipProofType ||
          !guest.relationshipProofNumber
        )
      ) {
        showValidationMessage(
          tr(
            `Please complete relationship proof details for Guest ${i + 1}.`,
            `कृपया अतिथी ${i + 1} साठी नातेसंबंधाच्या पुराव्याची माहिती पूर्ण करा.`
          )
        );

        return false;
      }
    }


    return true;
  };

  /* =================================
     CONTINUE
  ================================== */

  const handleContinue = () => {
    if (
      !validateForm()
    ) {
      return;
    }

    const bookingDraft: BookingDraft = {
      id: initialBooking?.id,

      category,

      bookingType,

      serviceman,

      guests,

      checkIn,

      checkOut,

    };

    if (receptionistDirect) {
      if (!onDirectContinue) {
        showValidationMessage(
          tr("Direct booking is not available.", "थेट बुकिंग उपलब्ध नाही.")
        );
        return;
      }
      onDirectContinue(bookingDraft, {
        roomType: directRoomType,
        roomId: directRoomId,
        bedIds: directBedIds,
        guestType: directGuestType,
        paymentMethod: directPaymentMethod,
        paymentReceived: directPaymentReceived,
        transactionNumber: directTransactionNumber,
        roomCategory: selectedDirectRoom?.category_name ?? "",
      });
      return;
    }

    onContinue(bookingDraft);
  };

  if (showInlineCheckIn) {
    return (
      <CheckIn
        userId={userId}
        userName={officerName}
        userRole={role}
        onBack={() => setShowInlineCheckIn(false)}
      />
    );
  }

  if (showInlineCheckOut) {
    return (
      <CheckOut
        userId={userId}
        userName={officerName}
        userRole={role}
        onBack={() => setShowInlineCheckOut(false)}
      />
    );
  }

  /* =================================
     UI
  ================================== */

  return (
    <main
      className={receptionistDirect ? "booking-screen receptionist-booking-screen" : "booking-screen"}
      onChangeCapture={() => setValidationMessage("")}
    >

      {/* =================================
          HEADER
      ================================== */}

      <header className="booking-header">

        <div>

          <span className="section-label">
            {tr(
              receptionistDirect ? "RECEPTION DESK" : "NEW BOOKING",
              receptionistDirect ? "रिसेप्शन डेस्क" : "नवीन बुकिंग"
            )}
          </span>

          <h1>
            {tr(
              receptionistDirect ? "Receptionist Dashboard" : "Accommodation Booking Form",
              receptionistDirect ? "रिसेप्शनिस्ट डॅशबोर्ड" : "निवास बुकिंग फॉर्म"
            )}
          </h1>

          <p>
            {categoryLabel}
            {" • "}
            {tr(
              receptionistDirect ? "Room Booking & Guest Management" : "Officer",
              receptionistDirect ? "खोली बुकिंग आणि अतिथी व्यवस्थापन" : "अधिकारी"
            )}
            : {receptionistDirect ? officerName : officerName}
          </p>

        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "14px",
            flexWrap: "wrap",
            justifyContent: "flex-end",
          }}
        >

          {languageSwitcher}

          {receptionistDirect && (
            <>
              <button
                type="button"
                className="secondary-action"
                onClick={() => setShowInlineCheckIn(true)}
              >
                {tr("Check-In", "चेक-इन")}
              </button>
              <button
                type="button"
                className="secondary-action"
                onClick={() => setShowInlineCheckOut(true)}
              >
                {tr("Check-Out", "चेक-आउट")}
              </button>
              {onOpenLegacyDashboard && (
                <button
                  type="button"
                  className="secondary-action"
                  onClick={onOpenLegacyDashboard}
                >
                  {tr("More menu", "अधिक पर्याय")}
                </button>
              )}
            </>
          )}

          <button
            type="button"
            className="availability-back-button"
            onClick={onBack}
          >
            ←{" "}
            {tr(
              "Back",
              "मागे"
            )}
          </button>

        </div>

      </header>

      {validationMessage && (
        <div
          className="booking-validation-message"
          role="alert"
          aria-live="polite"
        >
          {validationMessage}
        </div>
      )}

      {/* =================================
          BOOKING TYPE
      ================================== */}

      <section
        className="booking-card"
        style={{
          padding: "0",
          overflow: "hidden",
        }}
      >

        <div
          style={{
            padding:
              "24px 28px 18px",
            borderBottom:
              "1px solid #e2e7df",
          }}
        >

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent:
                "space-between",
              gap: "20px",
              flexWrap:
                "wrap",
            }}
          >

            <div>

              <div
                style={{
                  fontSize: "11px",
                  fontWeight: 800,
                  letterSpacing:
                    "1.8px",
                  color:
                    "#6f796c",
                  textTransform:
                    "uppercase",
                  marginBottom:
                    "6px",
                }}
              >
                {tr(
                  "Booking Type",
                  "बुकिंगचा प्रकार"
                )}
              </div>

              <div
                style={{
                  fontSize: "13px",
                  color:
                    "#747d72",
                }}
              >
                {tr(
                  "Select whether the guest is staying now or making a future reservation.",
                  "अतिथी सध्या मुक्काम करणार आहे की भविष्यासाठी आरक्षण करणार आहे ते निवडा."
                )}
              </div>

            </div>


            <div
              style={{
                display: "flex",
                alignItems:
                  "center",
                gap: "8px",
                padding:
                  "5px",
                background:
                  "#f1f4ef",
                border:
                  "1px solid #dce3d8",
                borderRadius:
                  "12px",
              }}
            >

              <button
                type="button"
                onClick={() =>
                  handleBookingTypeChange(
                    "CURRENT"
                  )
                }
                style={{
                  border:
                    bookingType ===
                    "CURRENT"
                      ? "1px solid #355d3b"
                      : "1px solid transparent",
                  background:
                    bookingType ===
                    "CURRENT"
                      ? "#355d3b"
                      : "transparent",
                  color:
                    bookingType ===
                    "CURRENT"
                      ? "#ffffff"
                      : "#52604f",
                  borderRadius:
                    "9px",
                  padding:
                    "12px 22px",
                  fontSize:
                    "12px",
                  fontWeight:
                    800,
                  letterSpacing:
                    "1px",
                  cursor:
                    "pointer",
                  minWidth:
                    "125px",
                  transition:
                    "all 0.2s ease",
                }}
              >
                {bookingType ===
                  "CURRENT" &&
                  "✓ "}

                {tr(
                  "CURRENT",
                  "सध्याचे"
                )}
              </button>


              <button
                type="button"
                onClick={() =>
                  handleBookingTypeChange(
                    "ADVANCE"
                  )
                }
                style={{
                  border:
                    bookingType ===
                    "ADVANCE"
                      ? "1px solid #355d3b"
                      : "1px solid transparent",
                  background:
                    bookingType ===
                    "ADVANCE"
                      ? "#355d3b"
                      : "transparent",
                  color:
                    bookingType ===
                    "ADVANCE"
                      ? "#ffffff"
                      : "#52604f",
                  borderRadius:
                    "9px",
                  padding:
                    "12px 22px",
                  fontSize:
                    "12px",
                  fontWeight:
                    800,
                  letterSpacing:
                    "1px",
                  cursor:
                    "pointer",
                  minWidth:
                    "125px",
                  transition:
                    "all 0.2s ease",
                }}
              >
                {bookingType ===
                  "ADVANCE" &&
                  "✓ "}

                {tr(
                  "ADVANCE",
                  "आगाऊ"
                )}
              </button>

            </div>

          </div>

        </div>


        {/* =================================
            TYPE INFORMATION
        ================================== */}

        <div
          style={{
            padding:
              "18px 28px 22px",
            background:
              "#fbfcfa",
          }}
        >

          <div
            style={{
              display: "grid",
              gridTemplateColumns:
                "repeat(2, minmax(0, 1fr))",
              gap: "14px",
            }}
          >

            <div
              onClick={() =>
                handleBookingTypeChange(
                  "CURRENT"
                )
              }
              style={{
                border:
                  bookingType ===
                  "CURRENT"
                    ? "1px solid #4f7654"
                    : "1px solid #dfe5dc",
                background:
                  bookingType ===
                  "CURRENT"
                    ? "#f2f7f1"
                    : "#ffffff",
                borderRadius:
                  "10px",
                padding:
                  "15px 17px",
                cursor:
                  "pointer",
                transition:
                  "all 0.2s ease",
              }}
            >

              <div
                style={{
                  display: "flex",
                  alignItems:
                    "center",
                  gap: "10px",
                  marginBottom:
                    "7px",
                }}
              >

                <span
                  style={{
                    width: "28px",
                    height: "28px",
                    display:
                      "inline-flex",
                    alignItems:
                      "center",
                    justifyContent:
                      "center",
                    borderRadius:
                      "50%",
                    background:
                      bookingType ===
                      "CURRENT"
                        ? "#355d3b"
                        : "#e8ede6",
                    color:
                      bookingType ===
                      "CURRENT"
                        ? "#ffffff"
                        : "#647060",
                    fontWeight:
                      800,
                    fontSize:
                      "13px",
                  }}
                >
                  {bookingType ===
                  "CURRENT"
                    ? "✓"
                    : "1"}
                </span>

                <strong
                  style={{
                    fontSize:
                      "14px",
                    color:
                      "#304633",
                  }}
                >
                  {tr(
                    "CURRENT",
                    "सध्याचे"
                  )}
                </strong>

              </div>

              <div
                style={{
                  fontSize:
                    "12px",
                  color:
                    "#697368",
                  lineHeight:
                    "1.5",
                }}
              >
                {tr(
                  "Stay starts today. The allotted room/bed will represent the current stay.",
                  "मुक्काम आजपासून सुरू होतो. दिलेली खोली/बेड सध्याच्या मुक्कामासाठी असेल."
                )}
              </div>

              <div
                style={{
                  marginTop:
                    "9px",
                  fontSize:
                    "11px",
                  fontWeight:
                    800,
                  letterSpacing:
                    "0.8px",
                  color:
                    "#4b654d",
                }}
              >
                {tr(
                  "CHECK-IN",
                  "चेक-इन"
                )}: {today}
              </div>

            </div>


            <div
              onClick={() =>
                handleBookingTypeChange(
                  "ADVANCE"
                )
              }
              style={{
                border:
                  bookingType ===
                  "ADVANCE"
                    ? "1px solid #4f7654"
                    : "1px solid #dfe5dc",
                background:
                  bookingType ===
                  "ADVANCE"
                    ? "#f2f7f1"
                    : "#ffffff",
                borderRadius:
                  "10px",
                padding:
                  "15px 17px",
                cursor:
                  "pointer",
                transition:
                  "all 0.2s ease",
              }}
            >

              <div
                style={{
                  display: "flex",
                  alignItems:
                    "center",
                  gap: "10px",
                  marginBottom:
                    "7px",
                }}
              >

                <span
                  style={{
                    width: "28px",
                    height: "28px",
                    display:
                      "inline-flex",
                    alignItems:
                      "center",
                    justifyContent:
                      "center",
                    borderRadius:
                      "50%",
                    background:
                      bookingType ===
                      "ADVANCE"
                        ? "#355d3b"
                        : "#e8ede6",
                    color:
                      bookingType ===
                      "ADVANCE"
                        ? "#ffffff"
                        : "#647060",
                    fontWeight:
                      800,
                    fontSize:
                      "13px",
                  }}
                >
                  {bookingType ===
                  "ADVANCE"
                    ? "✓"
                    : "2"}
                </span>

                <strong
                  style={{
                    fontSize:
                      "14px",
                    color:
                      "#304633",
                  }}
                >
                  {tr(
                    "ADVANCE",
                    "आगाऊ"
                  )}
                </strong>

              </div>

              <div
                style={{
                  fontSize:
                    "12px",
                  color:
                    "#697368",
                  lineHeight:
                    "1.5",
                }}
              >
                {tr(
                  "Future reservation. The allotted room/bed will remain booked until the stay begins.",
                  "भविष्यातील आरक्षण. मुक्काम सुरू होईपर्यंत दिलेली खोली/बेड आरक्षित राहील."
                )}
              </div>

              <div
                style={{
                  marginTop:
                    "9px",
                  fontSize:
                    "11px",
                  fontWeight:
                    800,
                  letterSpacing:
                    "0.8px",
                  color:
                    "#4b654d",
                }}
              >
                {tr(
                  "CHECK-IN",
                  "चेक-इन"
                )}: {tomorrow}{" "}
                {tr(
                  "OR LATER",
                  "किंवा त्यानंतर"
                )}
              </div>

            </div>

          </div>

        </div>

      </section>


      {receptionistDirect && (
        <section className="booking-card receptionist-direct-section">
          <div className="booking-section-title">
            <span>01</span>
            <div>
              <h2>{tr("Stay Duration & Room Occupancy", "मुक्काम कालावधी आणि खोलीतील अतिथी")}</h2>
              <p>{tr("Select stay dates, room type, room and occupancy category.", "मुक्कामाच्या तारखा, खोलीचा प्रकार, खोली आणि अतिथी वर्ग निवडा.")}</p>
            </div>
          </div>
          <div className="booking-grid receptionist-direct-grid">
            <label className="form-field">
              {tr("From Date *", "पासून तारीख *")}
              <input
                type="date"
                value={getDatePart(checkIn)}
                min={bookingType === "CURRENT" ? today : tomorrow}
                onChange={(event) => handleCheckInChange(event.target.value)}
              />
            </label>
            <label className="form-field">
              {tr("From Time *", "पासून वेळ *")}
              <input
                type="time"
                value={checkInTime}
                onChange={(event) => {
                  setCheckInTime(event.target.value);
                  if (event.target.value && checkIn) {
                    setCheckIn(createDateTime(getDatePart(checkIn), event.target.value));
                  }
                }}
              />
            </label>
            <label className="form-field">
              {tr("To Date *", "पर्यंत तारीख *")}
              <input
                type="date"
                value={getDatePart(checkOut)}
                min={getDatePart(checkIn)}
                onChange={(event) => handleCheckOutChange(event.target.value)}
              />
            </label>
            <label className="form-field">
              {tr("To Time *", "पर्यंत वेळ *")}
              <input
                type="time"
                value={checkOutTime}
                onChange={(event) => {
                  setCheckOutTime(event.target.value);
                  if (event.target.value && checkOut) {
                    setCheckOut(createDateTime(getDatePart(checkOut), event.target.value));
                  }
                }}
              />
            </label>
            <label className="form-field">
              {tr("Room Type *", "खोलीचा प्रकार *")}
              <select
                value={directRoomType}
                onChange={(event) => {
                  setDirectRoomType(event.target.value as DirectBookingDetails["roomType"]);
                  setDirectRoomId("");
                  setDirectBedIds({});
                }}
              >
                <option value="ROOM">{tr("Room", "खोली")}</option>
                <option value="BED">{tr("Bed / Seat", "बेड / जागा")}</option>
              </select>
            </label>
            <label className="form-field">
              {tr("Room No. *", "खोली क्र. *")}
              <select
                value={directRoomId}
                onChange={(event) => {
                  setDirectRoomId(event.target.value);
                  setDirectBedIds({});
                }}
              >
                <option value="">{tr("Select an available room", "उपलब्ध खोली निवडा")}</option>
                {directRooms
                  .filter((room) => {
                    const isBedCategory = ["DORMITORY", "HALL"].includes(
                      room.category_name.toUpperCase().replace(/[\s-]+/g, "_")
                    );
                    return directRoomType === "BED" ? isBedCategory : !isBedCategory;
                  })
                  .map((room) => (
                    <option key={room.id} value={room.id}>
                      {room.room_number} · {room.category_name}
                    </option>
                  ))}
              </select>
              {directRooms.length === 0 && (
                <small>{tr("No directly bookable rooms are available for this date.", "या तारखेसाठी थेट बुक करता येणाऱ्या खोल्या उपलब्ध नाहीत.")}</small>
              )}
            </label>
            <label className="form-field">
              {tr("Occupancy / Category *", "अतिथी वर्ग *")}
              <select
                value={directGuestType}
                onChange={(event) => setDirectGuestType(event.target.value as DirectBookingDetails["guestType"])}
              >
                <option value="ESM">{tr("Ex-Serviceman", "माजी सैनिक")}</option>
                <option value="SERVING">{tr("Serving", "सेवारत")}</option>
                <option value="CIVILIAN">{tr("Civilian", "नागरिक")}</option>
              </select>
            </label>
            <div className="receptionist-summary-tile">
              <span>{tr("Room Capacity", "खोलीची क्षमता")}</span>
              <strong>
                {selectedDirectRoom
                  ? `${selectedDirectRoom.room_capacity ?? selectedDirectRoom.bed_capacity ?? selectedDirectRoom.total_beds} ${tr("Guests", "अतिथी")}`
                  : "—"}
              </strong>
            </div>
            <div className="receptionist-summary-tile">
              <span>{tr("Room Rent (Per Day)", "दररोजचे भाडे")}</span>
              <strong>{directRate > 0 ? `₹ ${directRate.toLocaleString("en-IN")}` : "—"}</strong>
            </div>
            <div className="receptionist-summary-tile receptionist-summary-total">
              <span>{tr("Stay Duration / Total Rent", "मुक्काम / एकूण भाडे")}</span>
              <strong>
                {Number.isFinite(directTotal)
                  ? `${directStayDays} ${tr("Days", "दिवस")} · ₹ ${directTotal.toLocaleString("en-IN")}`
                  : "—"}
              </strong>
            </div>
          </div>
          {directRoomType === "BED" && selectedDirectRoom && (
            <div className="direct-bed-allocation">
              <h3>{tr("Assign one available bed to each occupant", "प्रत्येक अतिथीसाठी एक उपलब्ध बेड निवडा")}</h3>
              {guests.map((guest, index) => (
                <label className="form-field" key={`direct-bed-${index}`}>
                  {guest.name || `${tr("Occupant", "अतिथी")} ${index + 1}`}
                  <select
                    value={directBedIds[String(index)] ?? ""}
                    onChange={(event) => setDirectBedIds((current) => ({
                      ...current,
                      [String(index)]: event.target.value,
                    }))}
                  >
                    <option value="">{tr("Select available bed", "उपलब्ध बेड निवडा")}</option>
                    {directBeds.map((bed) => (
                      <option
                        key={bed.id}
                        value={bed.id}
                        disabled={Object.entries(directBedIds).some(
                          ([guestIndex, bedId]) => guestIndex !== String(index) && bedId === bed.id
                        )}
                      >
                        {tr("Bed", "बेड")} {bed.bed_number}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          )}
        </section>
      )}

      {receptionistDirect && (
        <section className="booking-card receptionist-direct-section">
          <div className="booking-section-title">
            <span>02</span>
            <div>
              <h2>{tr("Payment Details", "पेमेंट तपशील")}</h2>
              <p>{tr("Record the amount received for this booking.", "या बुकिंगसाठी प्राप्त झालेली रक्कम नोंदवा.")}</p>
            </div>
          </div>
          <div className="booking-grid receptionist-direct-grid">
            <label className="form-field">
              {tr("Payment Method *", "पेमेंट पद्धत *")}
              <select
                value={directPaymentMethod}
                onChange={(event) =>
                  setDirectPaymentMethod(event.target.value as DirectBookingDetails["paymentMethod"])
                }
              >
                <option value="CASH">{tr("Cash", "रोख")}</option>
                <option value="UPI">UPI</option>
                <option value="CHEQUE">{tr("Cheque", "धनादेश")}</option>
              </select>
            </label>
            <label className="form-field">
              {tr("Payment Received", "पेमेंट प्राप्त")}
              <select
                value={directPaymentReceived ? "YES" : "NO"}
                onChange={(event) => setDirectPaymentReceived(event.target.value === "YES")}
              >
                <option value="YES">{tr("Yes", "होय")}</option>
                <option value="NO">{tr("No", "नाही")}</option>
              </select>
            </label>
            {directPaymentMethod !== "CASH" && (
              <label className="form-field">
                {tr("Transaction / Cheque No. *", "व्यवहार / धनादेश क्रमांक *")}
                <input
                  value={directTransactionNumber}
                  onChange={(event) => setDirectTransactionNumber(event.target.value)}
                  placeholder={tr("Enter reference number", "संदर्भ क्रमांक प्रविष्ट करा")}
                />
              </label>
            )}
            <div className="receptionist-summary-tile receptionist-summary-total">
              <span>{tr("Amount to Receive", "प्राप्त करावयाची रक्कम")}</span>
              <strong>{Number.isFinite(directTotal) ? `₹ ${directTotal.toLocaleString("en-IN")}` : "—"}</strong>
            </div>
          </div>
        </section>
      )}

      {/* =================================
          SECTION 1
      ================================== */}

      <section className="booking-card">

        <div className="booking-section-title">

          <span>
            01
          </span>

          <div>

            <h2>
              {tr(
                "Serving / Ex-Servicemen Information",
                "सेवारत / माजी सैनिकांची माहिती"
              )}
            </h2>

            <p>
              {tr(
                "Enter the details of the serviceman.",
                "सैनिकाची माहिती प्रविष्ट करा."
              )}
            </p>

          </div>

        </div>


        <div className="booking-grid">

        {receptionistDirect && (
          <>
            <div className="form-field">
              <label>{tr("Applicant Type *", "अर्जदाराचा प्रकार *")}</label>
              <select
                value={serviceman.applicantType ?? ""}
                onChange={(event) => updateServiceman("applicantType", event.target.value)}
              >
                <option value="">{tr("Select applicant type", "अर्जदाराचा प्रकार निवडा")}</option>
                <option value="EX_SERVICEMAN">{tr("Ex-Serviceman", "माजी सैनिक")}</option>
                <option value="SERVING">{tr("Serving", "सेवारत")}</option>
                <option value="CIVILIAN">{tr("Civilian", "नागरिक")}</option>
              </select>
            </div>
            <div className="form-field">
              <label>{tr("Email", "ई-मेल")}</label>
              <input
                type="email"
                value={serviceman.email ?? ""}
                onChange={(event) => updateServiceman("email", event.target.value)}
                placeholder={tr("Applicant email", "अर्जदाराचा ई-मेल")}
              />
            </div>
          </>
        )}

          <div className="form-field service-number-autocomplete">

            <label>
              {tr(
                "Number *",
                "क्रमांक *"
              )}
            </label>

            <input
              role={canManageFamilyProfiles ? "combobox" : undefined}
              aria-autocomplete={canManageFamilyProfiles ? "list" : undefined}
              aria-expanded={canManageFamilyProfiles ? suggestionsOpen : undefined}
              aria-controls={canManageFamilyProfiles ? "service-number-suggestions" : undefined}
              aria-activedescendant={
                canManageFamilyProfiles && activeSuggestionIndex >= 0
                  ? `service-number-option-${activeSuggestionIndex}`
                  : undefined
              }
              value={
                serviceman.number
              }
              onFocus={() => {
                if (canManageFamilyProfiles) {
                  setSuggestionsOpen(true);
                }
              }}
              onBlur={() => setSuggestionsOpen(false)}
              onKeyDown={(event) => {
                if (!canManageFamilyProfiles) {
                  return;
                }
                if (event.key === "ArrowDown" && serviceNumberSuggestions.length > 0) {
                  event.preventDefault();
                  setSuggestionsOpen(true);
                  setActiveSuggestionIndex((current) =>
                    Math.min(current + 1, serviceNumberSuggestions.length - 1)
                  );
                } else if (event.key === "ArrowUp" && serviceNumberSuggestions.length > 0) {
                  event.preventDefault();
                  setActiveSuggestionIndex((current) => Math.max(current - 1, 0));
                } else if (
                  event.key === "Enter" &&
                  suggestionsOpen &&
                  activeSuggestionIndex >= 0
                ) {
                  event.preventDefault();
                  selectServiceNumberSuggestion(
                    serviceNumberSuggestions[activeSuggestionIndex]
                  );
                } else if (event.key === "Escape") {
                  setSuggestionsOpen(false);
                }
              }}
              onChange={(e) => {
                updateServiceman(
                  "number",
                  e.target.value
                );
                if (canManageFamilyProfiles) {
                  setSuggestionsOpen(true);
                }
              }}
              placeholder={tr(
                "Service / Registration No.",
                "सेवा / नोंदणी क्रमांक"
              )}
            />
            {canManageFamilyProfiles && suggestionsOpen && serviceNumberSuggestions.length > 0 && (
              <div
                className="service-number-suggestions"
                id="service-number-suggestions"
                role="listbox"
                aria-label={tr("Matching Service Numbers", "जुळणारे सेवा क्रमांक")}
              >
                {serviceNumberSuggestions.map((serviceNumber, index) => (
                  <button
                    type="button"
                    id={`service-number-option-${index}`}
                    role="option"
                    aria-selected={activeSuggestionIndex === index}
                    className={
                      activeSuggestionIndex === index
                        ? "service-number-suggestion active"
                        : "service-number-suggestion"
                    }
                    key={serviceNumber}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => selectServiceNumberSuggestion(serviceNumber)}
                  >
                    {serviceNumber}
                  </button>
                ))}
              </div>
            )}
            {canManageFamilyProfiles && familyProfileSearch === "loading" && (
              <small className="service-number-loading">
                {tr("Loading saved details…", "जतन केलेली माहिती लोड होत आहे…")}
              </small>
            )}

          </div>


          <div className="form-field">

            <label>
              {tr(
                "Rank *",
                "हुद्दा *"
              )}
            </label>

            <input
              value={
                serviceman.rank
              }
              onChange={(e) =>
                updateServiceman(
                  "rank",
                  e.target.value
                )
              }
              placeholder={tr(
                "Rank",
                "हुद्दा"
              )}
            />

          </div>


          <div className="form-field">

            <label>
              {tr(
                "Name *",
                "नाव *"
              )}
            </label>

            <input
              value={
                serviceman.name
              }
              onChange={(e) =>
                updateServiceman(
                  "name",
                  e.target.value
                )
              }
              placeholder={tr(
                "Full name",
                "पूर्ण नाव"
              )}
            />

          </div>


          <div className="form-field full">

            <label>
              {tr(
                "Address *",
                "पत्ता *"
              )}
            </label>

            <textarea
              value={
                serviceman.address
              }
              onChange={(e) =>
                updateServiceman(
                  "address",
                  e.target.value
                )
              }
              placeholder={tr(
                "Complete address",
                "पूर्ण पत्ता"
              )}
              rows={3}
            />

          </div>

          <div className="form-field">
            <label>{tr("Mobile Number *", "मोबाईल क्रमांक *")}</label>
            <input
              inputMode="numeric"
              maxLength={10}
              value={serviceman.mobile}
              onChange={(event) =>
                updateServiceman(
                  "mobile",
                  event.target.value.replace(/\D/g, "")
                )
              }
              placeholder={tr("10-digit mobile number", "१० अंकी मोबाईल क्रमांक")}
            />
          </div>


          <div className="form-field">
            <label>{tr("Aadhaar Number *", "आधार क्रमांक *")}</label>
            <input
              inputMode="numeric"
              maxLength={12}
              value={serviceman.aadhaar}
              onChange={(e) =>
                updateServiceman("aadhaar", e.target.value.replace(/\D/g, ""))
              }
              placeholder="12 digits"
            />
          </div>
          <div className="form-field">
            <label>{tr("Booking person's ID document *", "बुकिंग व्यक्तीचे ओळखपत्र *")}</label>
            <div className="booking-document-control">
              <label className="secondary-action booking-document-upload-button">
                {tr("Upload document", "दस्तऐवज अपलोड करा")}
                <input
                  className="booking-document-file-input"
                  type="file"
                  accept="application/pdf,image/jpeg,image/png"
                  aria-label={tr("Upload booking person's ID document", "बुकिंग व्यक्तीचे ओळखपत्र अपलोड करा")}
                  aria-required="true"
                  onChange={(event) => {
                    const file = event.target.files?.[0] ?? null;
                    if (file && file.size > 5 * 1024 * 1024) {
                      showValidationMessage(tr("Each document must be 5 MB or smaller.", "प्रत्येक दस्तऐवज ५ MB किंवा त्यापेक्षा कमी असावा."));
                      event.target.value = "";
                      return;
                    }
                    setServiceman((current) => ({ ...current, document: file }));
                  }}
                />
              </label>
              <button
                type="button"
                className="secondary-action"
                disabled={scanningDocumentFor !== null}
                onClick={() => void scanDocument("booking-person")}
              >
                {scanningDocumentFor === "booking-person"
                  ? tr("Scanning…", "स्कॅन होत आहे…")
                  : tr("Scan document", "दस्तऐवज स्कॅन करा")}
              </button>
            </div>
            <small className="booking-document-upload-note">
              {tr(
                "The document will upload when you save the booking.",
                "बुकिंग सेव्ह केल्यावर दस्तऐवज अपलोड होईल."
              )}
            </small>
            {scanningDocumentFor === "booking-person" && (
              <small className="booking-document-scan-status">
                {tr(
                  "Complete the scan in the scanner window that opened.",
                  "उघडलेल्या scanner window मध्ये scan पूर्ण करा."
                )}
              </small>
            )}
            {serviceman.document && (
              <>
                <small className="booking-document-name">
                  {tr("Selected:", "निवडलेली फाइल:")} {serviceman.document.name}
                </small>
                <BookingDocumentPreview
                  file={serviceman.document}
                  label={tr("Document preview", "दस्तऐवजाचा पूर्वावलोकन")}
                />
              </>
            )}
          </div>

        </div>

      </section>


      {/* =================================
          SECTION 2
      ================================== */}

      <section className="booking-card">

        <div className="booking-section-title">

          <span>
            02
          </span>

          <div>

            <h2>
              {tr(
                "Guest / Occupant Information",
                "अतिथी / रहिवासी माहिती"
              )}
            </h2>

            <p>
              {tr(
                "Enter the details of every person staying.",
                "मुक्काम करणाऱ्या प्रत्येक व्यक्तीची माहिती प्रविष्ट करा."
              )}
            </p>

          </div>

        </div>


        <div className="guest-count">

          <label>
            {tr(
              "Number of Guests / Occupants *",
              "अतिथी / रहिवाशांची संख्या *"
            )}
          </label>

          <input
            type="number"
            min={familyProfileSearch === "loaded" ? "0" : "1"}
            max="10"
            value={guestCountInput}
            onChange={(event) =>
              handleGuestCountChange(event.target.value)
            }
            onBlur={() => {
              if (!guestCountInput) {
                setGuestCountInput(String(guestCount));
              }
            }}
          />

          <span>
            {guestCount === 1
              ? tr(
                  "1 guest will be included",
                  "१ अतिथी समाविष्ट असेल"
                )
              : `${guestCount} ${tr(
                  "guests will be included",
                  "अतिथी समाविष्ट असतील"
                )}`}
          </span>

          <button
            type="button"
            className="add-guest-button"
            onClick={handleAddGuest}
            disabled={guestCount >= 10}
          >
            {tr("ADD GUEST / OCCUPANT +", "अतिथी / रहिवासी जोडा +")}
          </button>

        </div>

        {canManageFamilyProfiles && familyProfileSearch === "loaded" && (
          <div className="saved-family-profiles">
            <h3>{tr("Saved family profiles", "जतन केलेले कुटुंब प्रोफाइल")}</h3>
            {savedMemberProfile && (
              <p>
                {tr(
                  "Service member details were filled from the saved profile. Select guests for this booking below.",
                  "सेवा सदस्याची माहिती जतन केलेल्या प्रोफाइलमधून भरली आहे. या बुकिंगसाठी खालील अतिथी निवडा."
                )}
              </p>
            )}
            {savedGuestProfiles.length === 0 ? (
              <p>{tr("No saved guests found. Add guests below to save them for future bookings.", "जतन केलेले अतिथी आढळले नाहीत. भविष्यातील बुकिंगसाठी खाली अतिथी जोडा.")}</p>
            ) : (
              <div className="saved-family-profile-list">
                {savedGuestProfiles.map((profile) => {
                  const selected = guests.some(
                    (guest) => guest.familyProfileId === profile.id
                  );
                  return (
                    <div className="saved-family-profile" key={profile.id}>
                      <label>
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={(event) =>
                            void toggleSavedGuest(profile, event.target.checked)
                          }
                        />
                        <span>
                          <strong>{profile.guest_name}</strong>
                          {" — "}
                          {profile.relationship}
                          {profile.has_document
                            ? ` · ${tr("ID document saved", "ओळखपत्र जतन केले")}`
                            : ""}
                        </span>
                      </label>
                      <div className="saved-family-profile-actions">
                        <button
                          type="button"
                          className="secondary-action"
                          onClick={() => {
                            setFamilyProfileEdit({
                              id: profile.id,
                              guest_name: profile.guest_name,
                              gender: profile.gender,
                              guest_category: profile.guest_category,
                              relationship: profile.relationship,
                              mobile_number: profile.mobile_number,
                              address: profile.address ?? "",
                              aadhaar_number: profile.aadhaar_number,
                              relationship_proof_type: profile.relationship_proof_type ?? "",
                              relationship_proof_number: profile.relationship_proof_number ?? "",
                              has_document: profile.has_document,
                            });
                            setFamilyProfileDocument(null);
                          }}
                        >
                          {tr("Edit", "संपादित करा")}
                        </button>
                        <button
                          type="button"
                          className="secondary-action"
                          onClick={() => void deleteSavedGuestProfile(profile)}
                        >
                          {tr("Delete", "हटवा")}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {familyProfileEdit && (
              <div className="saved-family-profile-editor">
                <h4>{tr("Edit saved guest", "जतन केलेला अतिथी संपादित करा")}</h4>
                <div className="booking-grid">
                  <label className="form-field">
                    {tr("Name", "नाव")}
                    <input
                      value={familyProfileEdit.guest_name}
                      onChange={(event) => setFamilyProfileEdit((current) =>
                        current ? { ...current, guest_name: event.target.value } : current
                      )}
                    />
                  </label>
                  <label className="form-field">
                    {tr("Relationship", "नाते")}
                    <select
                      value={familyProfileEdit.relationship}
                      onChange={(event) => setFamilyProfileEdit((current) =>
                        current ? { ...current, relationship: event.target.value } : current
                      )}
                    >
                      {["SELF", "WIFE", "CHILD", "GUEST", "SON", "DAUGHTER", "MOTHER", "FATHER", "OTHER"].map((item) =>
                        <option key={item} value={item}>{item}</option>
                      )}
                    </select>
                  </label>
                  <label className="form-field">
                    {tr("Category", "वर्ग")}
                    <select
                      value={familyProfileEdit.guest_category}
                      onChange={(event) => setFamilyProfileEdit((current) =>
                        current ? { ...current, guest_category: event.target.value } : current
                      )}
                    >
                      {["MALE", "FEMALE", "CHILD", "GUEST"].map((item) =>
                        <option key={item} value={item}>{item}</option>
                      )}
                    </select>
                  </label>
                  <label className="form-field">
                    {tr("Gender", "लिंग")}
                    <select
                      value={familyProfileEdit.gender}
                      onChange={(event) => setFamilyProfileEdit((current) =>
                        current ? { ...current, gender: event.target.value } : current
                      )}
                    >
                      <option value="MALE">{tr("Male", "पुरुष")}</option>
                      <option value="FEMALE">{tr("Female", "महिला")}</option>
                    </select>
                  </label>
                  <label className="form-field">
                    {tr("Mobile", "मोबाईल")}
                    <input
                      inputMode="numeric"
                      maxLength={10}
                      value={familyProfileEdit.mobile_number}
                      onChange={(event) => setFamilyProfileEdit((current) =>
                        current ? { ...current, mobile_number: event.target.value.replace(/\D/g, "") } : current
                      )}
                    />
                  </label>
                  <label className="form-field">
                    {tr("Aadhaar", "आधार")}
                    <input
                      inputMode="numeric"
                      maxLength={12}
                      value={familyProfileEdit.aadhaar_number}
                      onChange={(event) => setFamilyProfileEdit((current) =>
                        current ? { ...current, aadhaar_number: event.target.value.replace(/\D/g, "") } : current
                      )}
                    />
                  </label>
                  <label className="form-field">
                    {tr("Address", "पत्ता")}
                    <input
                      value={familyProfileEdit.address}
                      onChange={(event) => setFamilyProfileEdit((current) =>
                        current ? { ...current, address: event.target.value } : current
                      )}
                    />
                  </label>
                  <label className="form-field">
                    {tr("Relationship proof type", "नातेसंबंधाचा पुरावा")}
                    <select
                      value={familyProfileEdit.relationship_proof_type}
                      onChange={(event) => setFamilyProfileEdit((current) =>
                        current ? { ...current, relationship_proof_type: event.target.value } : current
                      )}
                    >
                      <option value="">{tr("Select proof", "पुरावा निवडा")}</option>
                      {relationshipProofOptions.map((item) =>
                        <option key={item} value={item}>{item}</option>
                      )}
                    </select>
                  </label>
                  <label className="form-field">
                    {tr("Relationship proof number", "नातेसंबंध पुरावा क्रमांक")}
                    <input
                      value={familyProfileEdit.relationship_proof_number}
                      onChange={(event) => setFamilyProfileEdit((current) =>
                        current ? { ...current, relationship_proof_number: event.target.value } : current
                      )}
                    />
                  </label>
                  <label className="form-field full">
                    {tr("Replace saved ID document", "जतन केलेले ओळखपत्र बदला")}
                    <input
                      type="file"
                      accept="application/pdf,image/jpeg,image/png"
                      onChange={(event) => {
                        const file = event.target.files?.[0] ?? null;
                        if (file && file.size > 5 * 1024 * 1024) {
                          showValidationMessage(tr("Each document must be 5 MB or smaller.", "प्रत्येक दस्तऐवज ५ MB किंवा त्यापेक्षा कमी असावा."));
                          event.target.value = "";
                          return;
                        }
                        setFamilyProfileDocument(file);
                      }}
                    />
                    {familyProfileDocument?.name ?? (familyProfileEdit.has_document ? tr("Current document will be kept unless replaced.", "बदलले नाही तर सध्याचे ओळखपत्र जतन राहील.") : "")}
                  </label>
                </div>
                <div className="saved-family-profile-actions">
                  <button type="button" className="secondary-action" onClick={() => void saveGuestProfileEdit()}>
                    {tr("Save profile", "प्रोफाइल जतन करा")}
                  </button>
                  <button type="button" className="secondary-action" onClick={() => setFamilyProfileEdit(null)}>
                    {tr("Cancel", "रद्द करा")}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {guests.map(
          (
            guest,
            index
          ) => (

            <div
              className="guest-card"
              key={index}
            >

              <h3>
                {tr(
                  "Guest / Occupant",
                  "अतिथी / रहिवासी"
                )}{" "}
                {index + 1}
              </h3>


              <div className="booking-grid">

                {/* NAME */}

                <div className="form-field">

                  <label>
                    {tr(
                      "Name *",
                      "नाव *"
                    )}
                  </label>

                  <input
                    value={
                      guest.name
                    }
                    onChange={(e) =>
                      updateGuest(
                        index,
                        "name",
                        e.target.value
                      )
                    }
                    placeholder={tr(
                      "Guest name",
                      "अतिथीचे नाव"
                    )}
                  />

                </div>

                <div className="form-field">
                  <label>
                    {tr("Gender *", "लिंग *")}
                  </label>
                  <select
                    value={
                      ["CHILD", "GUEST"].includes(guest.gender)
                        ? guest.actualGender
                        : guest.gender
                    }
                    onChange={(event) =>
                      updateGuest(index, "gender", event.target.value)
                    }
                    required
                  >
                    <option value="">
                      {tr("Select gender", "लिंग निवडा")}
                    </option>
                    <option value="MALE">
                      {tr("Male", "पुरुष")}
                    </option>
                    <option value="FEMALE">
                      {tr("Female", "महिला")}
                    </option>
                  </select>
                </div>

                <div className="form-field full">
                  <label>{tr("Address", "पत्ता")}</label>
                  <textarea
                    rows={2}
                    value={guest.address}
                    onChange={(event) =>
                      updateGuest(index, "address", event.target.value)
                    }
                    placeholder={tr("Guest address", "अतिथीचा पत्ता")}
                  />
                </div>


                {/* RELATIONSHIP */}

                <div className="form-field">

                  <label>
                    {tr(
                      "Relationship with Soldier *",
                      "सैनिकाशी नाते *"
                    )}
                  </label>

                  <select
                    value={
                      guest.relationship
                    }
                    onChange={(e) =>
                      updateGuest(
                        index,
                        "relationship",
                        e.target.value
                      )
                    }
                  >

                    <option value="">
                      {tr(
                        "Select relationship",
                        "नाते निवडा"
                      )}
                    </option>

                    {relationshipOptions.map(
                      (
                        relationship
                      ) => {

                        const relationshipLabel =
                          relationship === "SELF"
                            ? tr(
                                "SELF",
                                "स्वतः"
                              )
                            : relationship === "WIFE"
                            ? tr(
                                "WIFE",
                                "पत्नी"
                              )
                            : relationship === "CHILD"
                            ? tr(
                                "Child [ Child (Age < 25) / Mother / Father ]",
                                "मुल [ मुल (वय < 25) / आई / वडील ]"
                              )
                            : tr(
                                "Guest [ Guest / Other / Child (Age > 25) ]",
                                "अतिथी [ अतिथी / इतर / मुल (वय > 25) ]"
                              );

                        return (
                          <option
                            key={
                              relationship
                            }
                            value={
                              relationship
                            }
                          >
                            {
                              relationshipLabel
                            }
                          </option>
                        );
                      }
                    )}

                  </select>

                </div>


                {/* MOBILE */}

                <div className="form-field">

                  <label>
                    {tr(
                      "Mobile Number *",
                      "मोबाईल क्रमांक *"
                    )}
                  </label>

                  <input
                    inputMode="numeric"
                    maxLength={10}
                    value={
                      guest.mobile
                    }
                    onChange={(e) =>
                      updateGuest(
                        index,
                        "mobile",
                        e.target.value.replace(/\D/g, "")
                      )
                    }
                    placeholder={tr(
                      "Mobile number",
                      "मोबाईल क्रमांक"
                    )}
                  />

                </div>


                <div className="form-field">
                  <label>{tr("Aadhaar Number *", "आधार क्रमांक *")}</label>
                  <input
                    inputMode="numeric"
                    maxLength={12}
                    value={guest.aadhaar}
                    onChange={(e) =>
                      updateGuest(
                        index,
                        "aadhaar",
                        e.target.value.replace(/\D/g, "")
                      )
                    }
                    placeholder="12 digits"
                  />
                </div>
                {receptionistDirect && (
                  <div className="form-field">
                    <label>{tr("Age *", "वय *")}</label>
                    <input
                      type="number"
                      min="0"
                      max="130"
                      value={guest.age ?? ""}
                      onChange={(event) =>
                        updateGuest(index, "age", event.target.value)
                      }
                      placeholder={tr("Age in years", "वय (वर्षे)")}
                    />
                  </div>
                )}
                <div className="form-field">
                  <label>{tr("Occupant ID document *", "अतिथीचे ओळखपत्र *")}</label>
                  <div className="booking-document-control">
                    <label className="secondary-action booking-document-upload-button">
                      {tr("Upload document", "दस्तऐवज अपलोड करा")}
                      <input
                        className="booking-document-file-input"
                        type="file"
                        accept="application/pdf,image/jpeg,image/png"
                        aria-label={tr(`Upload occupant ${index + 1} ID document`, `अतिथी ${index + 1} चे ओळखपत्र अपलोड करा`)}
                        aria-required={!guest.id}
                        onChange={(event) => {
                          const file = event.target.files?.[0] ?? null;
                          if (file && file.size > 5 * 1024 * 1024) {
                            showValidationMessage(tr("Each document must be 5 MB or smaller.", "प्रत्येक दस्तऐवज ५ MB किंवा त्यापेक्षा कमी असावा."));
                            event.target.value = "";
                            return;
                          }
                          setGuests((current) =>
                            current.map((item, itemIndex) =>
                              itemIndex === index
                                ? { ...item, document: file }
                                : item
                            )
                          );
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      className="secondary-action"
                      disabled={scanningDocumentFor !== null}
                      onClick={() => void scanDocument(index)}
                    >
                      {scanningDocumentFor === `occupant-${index}`
                        ? tr("Scanning…", "स्कॅन होत आहे…")
                        : tr("Scan document", "दस्तऐवज स्कॅन करा")}
                    </button>
                  </div>
                  <small className="booking-document-upload-note">
                    {tr(
                      "The document will upload when you save the booking.",
                      "बुकिंग सेव्ह केल्यावर दस्तऐवज अपलोड होईल."
                    )}
                  </small>
                  {scanningDocumentFor === `occupant-${index}` && (
                    <small className="booking-document-scan-status">
                      {tr(
                        "Complete the scan in the scanner window that opened.",
                        "उघडलेल्या scanner window मध्ये scan पूर्ण करा."
                      )}
                    </small>
                  )}
                  {guest.document && (
                    <>
                      <small className="booking-document-name">
                        {tr("Selected:", "निवडलेली फाइल:")} {guest.document.name}
                      </small>
                      <BookingDocumentPreview
                        file={guest.document}
                        label={tr("Document preview", "दस्तऐवजाचा पूर्वावलोकन")}
                      />
                    </>
                  )}
                </div>


                {/* RELATIONSHIP PROOF */}

                {guest.relationship &&
                  guest.relationship !==
                    "SELF" && (

                    <>

                      <div className="form-field">

                        <label>
                          {tr(
                            "Relationship Proof Type *",
                            "नातेसंबंधाच्या पुराव्याचा प्रकार *"
                          )}
                        </label>

                        <select
                          value={
                            guest.relationshipProofType
                          }
                          onChange={(e) =>
                            updateRelationshipProofType(
                              index,
                              e.target.value
                            )
                          }
                        >

                          <option value="">
                            {tr(
                              "Select relationship proof",
                              "नातेसंबंधाचा पुरावा निवडा"
                            )}
                          </option>

                          {relationshipProofOptions.map(
                            (
                              proof
                            ) => (
                              <option
                                key={
                                  proof
                                }
                                value={
                                  proof
                                }
                              >
                                {proof}
                              </option>
                            )
                          )}

                        </select>

                      </div>


                      <div className="form-field">

                        <label>
                          {tr(
                            "Relationship Proof Number *",
                            "नातेसंबंधाचा पुरावा क्रमांक *"
                          )}
                        </label>

                        <input
                          value={
                            guest.relationshipProofNumber
                          }
                          onChange={(e) =>
                            updateRelationshipProofNumber(
                              index,
                              e.target.value
                            )
                          }
                          placeholder={tr(
                            "Relationship proof number",
                            "नातेसंबंधाचा पुरावा क्रमांक"
                          )}
                        />

                      </div>

                    </>

                  )}

              </div>

            </div>
          )
        )}

      </section>


      {/* =================================
          SECTION 3
      ================================== */}

      <section className="booking-card">

        <div className="booking-section-title">

          <span>
            03
          </span>

          <div>

            <h2>
              {tr(
                "Duration of Stay",
                "मुक्कामाचा कालावधी"
              )}
            </h2>

            <p>
              {tr(
                "Enter the complete stay duration.",
                "संपूर्ण मुक्कामाचा कालावधी प्रविष्ट करा."
              )}
            </p>

          </div>

        </div>


        <div
          style={{
            marginBottom:
              "18px",
            padding:
              "13px 16px",
            borderRadius:
              "9px",
            background:
              bookingType ===
              "CURRENT"
                ? "#f2f7f1"
                : "#f5f7f3",
            border:
              "1px solid #dfe6dc",
            display:
              "flex",
            alignItems:
              "center",
            justifyContent:
              "space-between",
            gap:
              "15px",
            flexWrap:
              "wrap",
          }}
        >

          <div>

            <div
              style={{
                fontSize:
                  "11px",
                fontWeight:
                  800,
                letterSpacing:
                  "1px",
                color:
                  "#53604f",
                textTransform:
                  "uppercase",
              }}
            >
              {bookingType ===
              "CURRENT"
                ? tr(
                    "CURRENT STAY",
                    "सध्याचा मुक्काम"
                  )
                : tr(
                    "ADVANCE RESERVATION",
                    "आगाऊ आरक्षण"
                  )}
            </div>

            <div
              style={{
                marginTop:
                  "4px",
                fontSize:
                  "13px",
                color:
                  "#6e776b",
              }}
            >
              {bookingType ===
              "CURRENT"
                ? tr(
                    `Check-in must be today (${today}).`,
                    `चेक-इन आजच्या तारखेला असणे आवश्यक आहे (${today}).`
                  )
                : tr(
                    `Check-in must be ${tomorrow} or later.`,
                    `चेक-इन ${tomorrow} किंवा त्यानंतर असणे आवश्यक आहे.`
                  )}
            </div>

          </div>

          <div
            style={{
              fontSize:
                "11px",
              fontWeight:
                800,
              letterSpacing:
                "0.7px",
              color:
                "#355d3b",
            }}
          >
            {bookingType ===
            "CURRENT"
              ? tr(
                  "CURRENT → OCCUPIED",
                  "सध्याचे → व्यापलेले"
                )
              : tr(
                  "ADVANCE → BOOKED",
                  "आगाऊ → आरक्षित"
                )}
          </div>

        </div>


        <div className="booking-grid">

          <div className="form-field">

            <label>
              {tr(
                "Check-In Date *",
                "चेक-इन तारीख *"
              )}
            </label>

            <input
              type="date"
              min={
                bookingType ===
                "CURRENT"
                  ? today
                  : tomorrow
              }
              max={
                bookingType ===
                "CURRENT"
                  ? today
                  : undefined
              }
              value={
                getDatePart(checkIn)
              }
              onChange={(e) =>
                handleCheckInChange(
                  e.target.value
                )
              }
              aria-invalid={Boolean(checkInError)}
              aria-describedby={checkInError ? "booking-check-in-error" : undefined}
            />
            <label style={{ marginTop: "12px" }}>
              {tr("Check-In Time *", "चेक-इन वेळ *")}
            </label>
            <input
              type="time"
              value={checkInTime}
              onChange={(event) => {
                const value = event.target.value;
                setCheckInTime(value);
                if (value && checkIn) {
                  setCheckIn(createDateTime(getDatePart(checkIn), value));
                }
              }}
              required
            />
            {checkInError && (
              <small
                id="booking-check-in-error"
                className="booking-field-error"
                role="alert"
              >
                {checkInError}
              </small>
            )}

            <small
              style={{
                display:
                  "block",
                marginTop:
                  "7px",
                color:
                  "#7b8478",
                fontSize:
                  "11px",
              }}
            >
              {bookingType ===
              "CURRENT"
                ? tr(
                    `Today only: ${today}`,
                    `फक्त आज: ${today}`
                  )
                : tr(
                    `Tomorrow onward: ${tomorrow} or later`,
                    `उद्यापासून: ${tomorrow} किंवा त्यानंतर`
                  )}
            </small>

          </div>


          <div className="form-field">

            <label>
              {tr(
                "Check-Out Date *",
                "चेक-आउट तारीख *"
              )}
            </label>

            <input
              type="date"
              min={
                checkIn
                  ? getDatePart(checkIn)
                  : undefined
              }
              value={
                getDatePart(checkOut)
              }
              onChange={(e) =>
                handleCheckOutChange(
                  e.target.value
                )
              }
              aria-invalid={Boolean(checkOutError)}
              aria-describedby={checkOutError ? "booking-check-out-error" : undefined}
            />
            <label style={{ marginTop: "12px" }}>
              {tr("Check-Out Time *", "चेक-आउट वेळ *")}
            </label>
            <input
              type="time"
              value={checkOutTime}
              onChange={(event) => {
                const value = event.target.value;
                setCheckOutTime(value);
                if (value && checkOut) {
                  setCheckOut(createDateTime(getDatePart(checkOut), value));
                }
              }}
              required
            />
            {checkOutError && (
              <small
                id="booking-check-out-error"
                className="booking-field-error"
                role="alert"
              >
                {checkOutError}
              </small>
            )}

            <small
              style={{
                display:
                  "block",
                marginTop:
                  "7px",
                color:
                  "#7b8478",
                fontSize:
                  "11px",
              }}
            >
              {tr(
                "Must be after the check-in date.",
                "चेक-इनच्या तारखेनंतरची तारीख असणे आवश्यक आहे."
              )}
            </small>

          </div>

        </div>

        <p
          style={{
            margin: "14px 0 0",
            padding: "10px 12px",
            borderRadius: "8px",
            background: "#f2f7f0",
            color: "#355d3b",
            fontSize: "12px",
            lineHeight: 1.5,
          }}
          role="note"
        >
          {tr(
            `Default check-in and check-out time is 1:00 PM; you can change it above. Same-day room reuse is allowed after the previous guest checks out and housekeeping clears the accommodation.`,
            `चेक-इन आणि चेक-आउटची डिफॉल्ट वेळ दुपारी १:०० आहे; ती वरील वेळ निवडून बदलता येते. मागील अतिथीने चेक-आउट केल्यानंतर आणि हाऊसकीपिंगने खोली स्वच्छ केल्यानंतर ती त्याच दिवशी पुन्हा देता येईल.`
          )}
        </p>

      </section>


      {/* =================================
          FOOTER ACTION
      ================================== */}

      <div className="booking-actions">

        <button
          type="button"
          className="secondary-action"
          onClick={onBack}
        >
          {tr(
            "CANCEL",
            "रद्द करा"
          )}
        </button>


        <button
          type="button"
          className="continue-booking-button"
          onClick={
            handleContinue
          }
        >
          {tr(
            receptionistDirect ? "BOOK & ALLOT" : "CONTINUE TO SEAT MATRIX →",
            receptionistDirect ? "बुक आणि वाटप करा" : "सीट मॅट्रिक्सकडे पुढे जा →"
          )}
        </button>

      </div>

    </main>
  );
}

export default Booking;
