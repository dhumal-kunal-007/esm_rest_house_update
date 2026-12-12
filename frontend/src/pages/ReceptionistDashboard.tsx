import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "../App.css";
import { apiFetch } from "../api";
import type { User } from "../App";
import type { BookingDraft, DirectBookingDetails, Guest } from "./Booking";
import { MAX_BOOKING_GUESTS, removeGuestAt, roomGuestCapacity } from "./receptionistGuests";
import CheckoutFeedback, {
  type CheckoutFeedbackContext,
  type CheckoutFeedbackValues,
} from "./CheckoutFeedback";

type Operation = "CURRENT" | "ADVANCE" | "CHECK_IN" | "CHECK_OUT";

interface RoomOption {
  id: string;
  room_number: string;
  category_name: string;
  room_status: string;
  total_beds: number;
  available_beds: number;
  room_capacity?: number | null;
  bed_capacity?: number | null;
  can_book?: boolean;
  can_approve?: boolean;
  is_other_authority_room?: boolean;
  esm_room_rate?: number | null;
  serving_room_rate?: number | null;
  civilian_room_rate?: number | null;
  allowed_gender?: string | null;
  gender_restriction?: string | null;
  assignments?: RoomAssignment[];
}

interface RoomAssignment {
  booking_reference?: string;
  booking_person_name?: string;
  booking_person_mobile?: string;
  guest_name?: string;
  mobile_number?: string;
  guest_address?: string;
  check_in_date?: string;
  expected_check_out_date?: string;
  check_in_time?: string;
  expected_check_out_time?: string;
  check_in_status?: string;
}

interface BedOption {
  id: string;
  bed_number: number;
  bed_status: string;
  booking_reference?: string;
  booking_person_name?: string;
  booking_person_mobile?: string;
  guest_name?: string;
  mobile_number?: string;
  guest_address?: string;
  check_in_date?: string;
  expected_check_out_date?: string;
  check_in_time?: string;
  expected_check_out_time?: string;
}

interface Reservation {
  allotment_id: string;
  booking_id: string;
  booking_reference: string;
  booking_person_name?: string | null;
  guest_id: string;
  guest_name: string;
  mobile_number?: string | null;
  room_id: string;
  room_number: string;
  category_name?: string;
  gender_restriction?: string;
  allowed_gender?: string;
  bed_id?: string | null;
  bed_number?: number | null;
  check_in_date: string;
  expected_check_out_date: string;
  check_in_available?: boolean;
  check_in_status?: string;
  booking_person_address?: string | null;
  booking_person_structured_address?: NonNullable<BookingDraft["serviceman"]["structuredAddress"]> | null;
  guest_type?: "ESM" | "SERVING" | "CIVILIAN" | null;
  is_final_checkout_group?: boolean;
}

interface PostalRecord {
  id: string | number;
  post_office_name: string;
  locality?: string | null;
  taluka?: string | null;
  district?: string | null;
  state?: string | null;
}

const postalLocality = (record: PostalRecord) =>
  [record.locality, record.post_office_name !== record.locality ? record.post_office_name : null]
    .filter(Boolean).join(", ");

const postalLabel = (record: PostalRecord) =>
  [postalLocality(record), record.taluka, record.district, record.state].filter(Boolean).join(" — ");

const uniquePostalLabel = (record: PostalRecord, records: PostalRecord[]) => {
  const label = postalLabel(record);
  return records.filter((item) => postalLabel(item) === label).length > 1
    ? `${label} — ${record.id}` : label;
};

interface SavedGuestProfile {
  id: string;
  guest_name: string;
  gender: string;
  guest_category: string;
  relationship: string;
  mobile_number: string;
  address: string | null;
  aadhaar_number: string;
  has_document: boolean;
}

interface SavedServiceMemberProfile {
  id: string;
  service_number: string;
  rank: string;
  full_name: string;
  mobile_number: string;
  address: string;
  structured_address?: NonNullable<BookingDraft["serviceman"]["structuredAddress"]> | null;
  aadhaar_number: string;
  has_document: boolean;
}

interface ReceptionistDashboardProps {
  user: User;
  onLogout: () => void;
  onHousekeeping: () => void;
  onLostAndFound: () => void;
  onDailyReport: () => void;
  onBookingCancellation: () => void;
  onRecentBookings: () => void;
  onDirectContinue: (
    booking: BookingDraft,
    details: DirectBookingDetails
  ) => boolean | void | Promise<boolean | void>;
}

const today = () => {
  const date = new Date();
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
};

const addDays = (dateValue: string, days: number) => {
  const date = new Date(`${dateValue}T12:00:00`);
  date.setDate(date.getDate() + days);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
};

const formatDateTime = (
  dateValue?: string,
  timeValue?: string,
  fallbackTime = ""
) => {
  if (!dateValue) return "Not available";
  const date = String(dateValue).slice(0, 10);
  const time = String(timeValue || fallbackTime).slice(0, 5);
  return time ? `${date} · ${time}` : date;
};

type OccupantRow = Guest & { rowKey: number };
let nextOccupantKey = 0;

const formatDateDisplay = (value: string) => {
  const [year, month, day] = value.split("-");
  return year && month && day ? `${day}-${month}-${year}` : "";
};

const formatScheduledDateTime = (
  dateValue?: string,
  timeValue?: string
) => {
  if (!dateValue) return "Not available";
  const date = formatDateDisplay(dateValue.slice(0, 10));
  const time = String(timeValue || "13:00").slice(0, 5);
  return `${date} · ${time}`;
};

function ReceptionistDateField({
  value,
  disabled,
  min,
  onChange,
}: {
  value: string;
  disabled?: boolean;
  min?: string;
  onChange: (value: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <div className="receptionist-date-field">
      <span>{formatDateDisplay(value)}</span>
      <input
        ref={inputRef}
        type="date"
        value={value}
        disabled={disabled}
        min={min}
        aria-label="Date in DD-MM-YYYY format"
        onChange={(event) => onChange(event.target.value)}
      />
      <button
        type="button"
        className="receptionist-date-picker-button"
        aria-label="Open calendar"
        disabled={disabled}
        onClick={() => inputRef.current?.showPicker()}
      >
        <span aria-hidden="true" />
      </button>
    </div>
  );
}

const emptyGuest = (): OccupantRow => ({
  rowKey: ++nextOccupantKey,
  name: "",
  gender: "",
  actualGender: "",
  relationship: "",
  mobile: "",
  address: "",
  relationshipProofType: "",
  relationshipProofNumber: "",
  aadhaar: "",
  age: "",
  email: "",
});

const operationLabels: Record<Operation, string> = {
  CURRENT: "Current Booking",
  ADVANCE: "Advance Booking",
  CHECK_IN: "Check-in",
  CHECK_OUT: "Check-out",
};

const categoryForRoom = (category: string) => {
  const normalized = category.trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (["DM", "DORMITORY", "HALL"].includes(normalized)) return "DORMITORY";
  if (normalized === "VIP") return "VIP";
  if (normalized === "AC") return "AC";
  return "NON_AC";
};

const roomCategoryKey = (category: string, roomNumber = "") => {
  const normalized = category.trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (normalized === "AC") return "AC";
  if (normalized === "VIP") return "VIP";
  if (["DM", "DORMITORY", "HALL"].includes(normalized)) return "DM_HALL";
  const normalizedRoomNumber = roomNumber.trim().toUpperCase();
  if (/^AC(?:\s|$)/.test(normalizedRoomNumber)) return "AC";
  if (/^(?:NAC|NON(?:[\s_-]?AC))(?:\s|$)/.test(normalizedRoomNumber)) {
    return "NON_AC";
  }
  return "NON_AC";
};

const roomGroupKey = (room: RoomOption) => {
  const categoryKey = roomCategoryKey(
    room.category_name,
    room.room_number
  );
  if (categoryKey !== "DM_HALL") return categoryKey;
  return roomGender(room) === "FEMALE"
    ? "FEMALE_DM"
    : "MALE_DM_HALL";
};

const isBedRoom = (room: RoomOption | null) =>
  Boolean(room && ["DM", "DORMITORY", "HALL"].includes(
    room.category_name.trim().toUpperCase().replace(/[\s-]+/g, "_")
  ));

const roomGender = (room: RoomOption) =>
  String(room.gender_restriction || room.allowed_gender || "ANY")
    .trim()
    .toUpperCase();

const roomStatusLabel = (room: RoomOption) => {
  const status = room.room_status.toUpperCase();
  if (status === "BOOKED") return "Booked";
  if (status === "NEEDS_CLEANING") return "Needs cleaning";
  if (status === "CLEANING") return "Cleaning";
  if (status === "RESERVED") return "Reserved";
  if (status === "OCCUPIED") return "Occupied";
  if (status === "MAINTENANCE") return "Maintenance";
  if (status === "OUT_OF_SERVICE") return "Out of service";
  return "Available";
};

const dmSortOrder = (room: RoomOption) => {
  const normalizedCategory = room.category_name
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
  if (normalizedCategory === "HALL") return 3;
  const gender = roomGender(room);
  if (gender === "FEMALE") return 0;
  if (gender === "MALE") return 1;
  return 2;
};

function ReceptionistDashboard({
  user,
  onLogout,
  onHousekeeping,
  onLostAndFound,
  onDailyReport,
  onBookingCancellation,
  onRecentBookings,
  onDirectContinue,
}: ReceptionistDashboardProps) {
  const currentDate = today();
  const [operation, setOperation] = useState<Operation>("CURRENT");
  const [dateMode, setDateMode] = useState<"TODAY" | "SELECT">("TODAY");
  const [selectedDate, setSelectedDate] = useState(currentDate);
  const [checkOutDate, setCheckOutDate] = useState(addDays(currentDate, 1));
  const [rooms, setRooms] = useState<RoomOption[]>([]);
  const [beds, setBeds] = useState<BedOption[]>([]);
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [selectedRoomId, setSelectedRoomId] = useState("");
  const [selectedReservationId, setSelectedReservationId] = useState("");
  const [selectedBedIds, setSelectedBedIds] = useState<Record<string, string>>({});
  const [selectedDetailsBedId, setSelectedDetailsBedId] = useState("");
  const [openRoomGroup, setOpenRoomGroup] = useState<string | null>(null);
  const [moreOptionsOpen, setMoreOptionsOpen] = useState(false);
  const [hoverDetails, setHoverDetails] = useState<{
    x: number;
    y: number;
    room: RoomOption | null;
    bed: BedOption | null;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [verified, setVerified] = useState(false);

  const [applicantType, setApplicantType] = useState("EX_SERVICEMAN");
  const [serviceNumber, setServiceNumber] = useState("");
  const [rank, setRank] = useState("");
  const [applicantName, setApplicantName] = useState("");
  const [mobile, setMobile] = useState("");
  const [aadhaar, setAadhaar] = useState("");
  const [applicantPincode, setApplicantPincode] = useState("");
  const [applicantLocality, setApplicantLocality] = useState("");
  const [applicantTaluka, setApplicantTaluka] = useState("");
  const [applicantDistrict, setApplicantDistrict] = useState("");
  const [applicantState, setApplicantState] = useState("");
  const [postalRecordId, setPostalRecordId] = useState("");
  const [postalRecords, setPostalRecords] = useState<PostalRecord[]>([]);
  const [postalStatus, setPostalStatus] = useState("");
  const postalRequest = useRef(0);
  const [email, setEmail] = useState("");
  const [applicantDocument, setApplicantDocument] = useState<File | null>(null);
  const [serviceNumberSuggestions, setServiceNumberSuggestions] = useState<string[]>([]);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [savedGuestProfiles, setSavedGuestProfiles] = useState<SavedGuestProfile[]>([]);
  const [loadedProfileNumber, setLoadedProfileNumber] = useState("");
  const [guestType, setGuestType] = useState<"ESM" | "SERVING" | "CIVILIAN">("ESM");
  const [paymentMethod, setPaymentMethod] = useState<"CASH" | "UPI" | "CHEQUE">("CASH");
  const [transactionNumber, setTransactionNumber] = useState("");
  const [checkoutType, setCheckoutType] = useState<
    "SCHEDULED" | "PRE_CHECKOUT" | "DELAYED_CHECKOUT"
  >("SCHEDULED");
  const [checkoutFeedbackContext, setCheckoutFeedbackContext] =
    useState<CheckoutFeedbackContext | null>(null);
  const [checkoutFeedbackDraft, setCheckoutFeedbackDraft] =
    useState<CheckoutFeedbackValues | null>(null);
  const [feedbackLoading, setFeedbackLoading] = useState(false);
  const [childrenBelowTwelve, setChildrenBelowTwelve] = useState("0");
  const [occupants, setOccupants] = useState<OccupantRow[]>(() => [emptyGuest()]);
  const occupantsPanelRef = useRef<HTMLDivElement>(null);
  const [occupantsPanelHeight, setOccupantsPanelHeight] = useState(0);

  useEffect(() => {
    const panel = occupantsPanelRef.current;
    if (!panel) return;
    const observer = new ResizeObserver((entries) => {
      setOccupantsPanelHeight(entries[0]?.contentRect.height ?? 0);
    });
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);

  const openMoreOption = (
    event: React.MouseEvent<HTMLButtonElement>,
    action: () => void
  ) => {
    event.preventDefault();
    event.stopPropagation();
    setMoreOptionsOpen(false);
    action();
  };

  const selectedRoom = rooms.find((room) => room.id === selectedRoomId) ?? null;
  const applicantAddress = [
    applicantLocality.trim(),
    applicantTaluka.trim(),
    applicantDistrict.trim(),
    applicantState.trim(),
    applicantPincode.trim(),
  ]
    .filter(Boolean)
    .join(", ");
  const selectedReservation =
    reservations.find((item) => item.allotment_id === selectedReservationId) ?? null;
  const isBookingOperation = operation === "CURRENT" || operation === "ADVANCE";
  const isRoomLocked =
    !selectedRoomId ||
    ((operation === "CHECK_IN" || operation === "CHECK_OUT") &&
      !selectedReservationId) ||
    (isBookingOperation &&
      (selectedRoom?.available_beds ?? 0) <= 0);
  useEffect(() => {
    if (isRoomLocked || !isBookingOperation || !/^[1-9][0-9]{5}$/.test(applicantPincode)) return;
    const controller = new AbortController();
    const request = ++postalRequest.current;
    let current = true;
    const lookup = async () => {
      setPostalStatus("Searching…");
      try {
        const response = await apiFetch(
          "http://localhost:5000/api/address/pincode/" + applicantPincode,
          { signal: controller.signal }
        );
        if (!response.ok) throw new Error("Lookup unavailable");
        const data = await response.json();
        if (!current || request !== postalRequest.current) return;
        const records = Array.isArray(data.records) ? data.records as PostalRecord[] : [];
        setPostalRecords(records);
        setPostalStatus(records.length ? records.length + " post office(s)" : "No records; enter manually");
      } catch {
        if (current && request === postalRequest.current) {
          setPostalRecords([]);
          setPostalStatus("Lookup unavailable; enter manually");
        }
      }
    };
    void lookup();
    return () => { current = false; controller.abort(); };
  }, [applicantPincode, isRoomLocked, isBookingOperation]);

  const feedbackRequired =
    operation === "CHECK_OUT" &&
    Boolean(selectedReservation?.is_final_checkout_group) &&
    !checkoutFeedbackContext?.feedback;
  const selectedDetailsBed =
    beds.find((bed) => bed.id === selectedDetailsBedId) ?? null;
  const hoverAssignment =
    hoverDetails?.bed?.bed_status === "OCCUPIED"
      ? hoverDetails.bed
      : hoverDetails?.room?.assignments?.[0];
  const hoverOccupants =
    hoverDetails?.bed?.bed_status === "OCCUPIED"
      ? [hoverDetails.bed.guest_name].filter(
          (name): name is string => Boolean(name)
        )
      : hoverDetails?.room?.assignments
          ?.map((assignment) => assignment.guest_name)
          .filter((name): name is string => Boolean(name)) ?? [];

  const showHoverDetails = (
    event: React.MouseEvent<HTMLButtonElement> | React.FocusEvent<HTMLButtonElement>,
    room: RoomOption | null,
    bed: BedOption | null
  ) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const panelRect =
      event.currentTarget.closest(".receptionist-room-options")?.getBoundingClientRect();
    setHoverDetails({
      x: Math.max(
        8,
        Math.min(
          (panelRect?.right ?? rect.right) + 14,
          window.innerWidth - 470
        )
      ),
      y: Math.max(
        8,
        Math.min(
          rect.top,
          window.innerHeight - 190
        )
      ),
      room,
      bed,
    });
  };
  const roomCapacity = roomGuestCapacity(selectedRoom, isBedRoom(selectedRoom));
  // Report the fixed panel's readability limit without restricting row entry.
  const visibleGuestLimit = Math.max(1, Math.floor((occupantsPanelHeight - 46 - (savedGuestProfiles.length ? 39 : 0)) / 19));
  const guestRowsCompressed = occupants.length > visibleGuestLimit;
  const guestEditingDisabled = isRoomLocked || !isBookingOperation || busy;
  const stayDays = Math.max(1, Math.ceil(
    (new Date(`${checkOutDate}T12:00:00`).getTime() -
      new Date(`${selectedDate}T12:00:00`).getTime()) /
      86_400_000
  ));
  const rate = selectedRoom
    ? Number(
        guestType === "ESM"
          ? selectedRoom.esm_room_rate
          : guestType === "SERVING"
          ? selectedRoom.serving_room_rate
          : selectedRoom.civilian_room_rate
      )
    : 0;
  const total = rate * stayDays;

  const fetchSavedProfileDocument = useCallback(
    async (profileId: string, isServiceMember = false): Promise<File> => {
      const endpoint = isServiceMember
        ? `http://localhost:5000/api/bookings/family-profiles/member/${profileId}/document`
        : `http://localhost:5000/api/bookings/family-profiles/${profileId}/document`;
      const response = await apiFetch(endpoint);
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.message || "Unable to retrieve the saved ID document.");
      }
      const blob = await response.blob();
      const extension =
        blob.type === "application/pdf"
          ? "pdf"
          : blob.type === "image/png"
          ? "png"
          : "jpg";
      return new File([blob], `saved-document-${profileId}.${extension}`, {
        type: blob.type,
      });
    },
    []
  );

  const loadSavedProfiles = useCallback(
    async (number: string) => {
      const normalized = number.trim().toUpperCase();
      if (!normalized || loadedProfileNumber === normalized) return;
      try {
        const response = await apiFetch(
          `http://localhost:5000/api/bookings/family-profiles?service_number=${encodeURIComponent(normalized)}`
        );
        const data = await response.json();
        if (!response.ok) {
          throw new Error(data.message || "Unable to load saved family profiles.");
        }
        const member = data.serviceMember as SavedServiceMemberProfile | null;
        const profiles = (data.guests ?? []) as SavedGuestProfile[];
        setSavedGuestProfiles(profiles);
        setLoadedProfileNumber(normalized);
        if (member) {
          setServiceNumber(member.service_number);
          setRank(member.rank);
          setApplicantName(member.full_name);
          setMobile(member.mobile_number ?? "");
          const savedAddress = member.structured_address;
          setApplicantPincode(savedAddress?.pincode ?? "");
          setApplicantLocality(savedAddress?.locality ?? member.address ?? "");
          setApplicantTaluka(savedAddress?.taluka ?? "");
          setApplicantDistrict(savedAddress?.district ?? "");
          setApplicantState(savedAddress?.state ?? "");
          setPostalRecordId(savedAddress?.postalRecordId ?? "");
          setPostalRecords([]);
          setPostalStatus("");
          setAadhaar(member.aadhaar_number ?? "");
          if (member.has_document) {
            try {
              setApplicantDocument(
                await fetchSavedProfileDocument(member.id, true)
              );
            } catch (error) {
              console.error("Saved applicant document retrieval failed:", error);
              setMessage(
                error instanceof Error
                  ? error.message
                  : "Unable to retrieve the saved applicant document."
              );
            }
          }
        } else {
          setSavedGuestProfiles([]);
        }
      } catch (error) {
        setLoadedProfileNumber("");
        setSavedGuestProfiles([]);
        setMessage(
          error instanceof Error
            ? error.message
            : "Unable to load saved family profiles."
        );
      }
    },
    [fetchSavedProfileDocument, loadedProfileNumber]
  );

  const filteredReservations = useMemo(() => {
    if (operation === "CHECK_IN") {
      return reservations.filter(
        (item) => item.check_in_date.slice(0, 10) === selectedDate
      );
    }
    if (operation === "CHECK_OUT") return reservations;
    return reservations.filter(
      (item) => item.expected_check_out_date.slice(0, 10) === selectedDate
    );
  }, [operation, reservations, selectedDate]);

  const resetDependentState = () => {
    setSelectedRoomId("");
    setSelectedReservationId("");
    setSelectedBedIds({});
    setSelectedDetailsBedId("");
    setOpenRoomGroup(null);
    setHoverDetails(null);
    setCheckoutFeedbackContext(null);
    setCheckoutFeedbackDraft(null);
    setVerified(false);
    setMessage("");
  };

  const resetBookingFields = () => {
    postalRequest.current += 1;
    setApplicantType("EX_SERVICEMAN");
    setServiceNumber("");
    setRank("");
    setApplicantName("");
    setMobile("");
    setAadhaar("");
    setApplicantPincode("");
    setApplicantLocality("");
    setApplicantTaluka("");
    setApplicantDistrict("");
    setApplicantState("");
    setPostalRecordId("");
    setPostalRecords([]);
    setPostalStatus("");
    setEmail("");
    setApplicantDocument(null);
    setSavedGuestProfiles([]);
    setLoadedProfileNumber("");
    setServiceNumberSuggestions([]);
    setSuggestionsOpen(false);
    setGuestType("ESM");
    setPaymentMethod("CASH");
    setTransactionNumber("");
    setCheckoutType("SCHEDULED");
    setChildrenBelowTwelve("0");
    setOccupants([emptyGuest()]);
  };

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setMessage("");
      try {
        if (operation === "CHECK_IN" || operation === "CHECK_OUT") {
          const endpoint =
            operation === "CHECK_IN"
              ? "http://localhost:5000/api/check-ins/eligible"
              : "http://localhost:5000/api/check-outs/eligible";
          const response = await apiFetch(endpoint, { cache: "no-store" });
          const data = await response.json();
          if (!response.ok) throw new Error(data.message || "Unable to load reservations.");
          const list = Array.isArray(data)
            ? data
            : Array.isArray(data.guests)
            ? data.guests
            : Array.isArray(data.value)
            ? data.value
            : [];
          if (!cancelled) {
            setReservations(list);
            setRooms(
              Array.from(
                new Map<string, RoomOption>(
                  list.map((item: Reservation) => [
                    item.room_id,
                    {
                      id: item.room_id,
                      room_number: item.room_number,
                      category_name: item.category_name || (item.bed_id ? "DORMITORY" : "ROOM"),
                      gender_restriction: item.gender_restriction,
                      allowed_gender: item.allowed_gender,
                      room_status:
                        operation === "CHECK_IN" ? "RESERVED" : "OCCUPIED",
                      total_beds: item.bed_id ? 1 : 1,
                      available_beds: operation === "CHECK_IN" ? 1 : 0,
                    },
                  ])
                ).values()
              )
            );
          }
        } else {
          const endDate = operation === "CURRENT" ? addDays(selectedDate, 1) : checkOutDate;
          const query = `check_in_date=${encodeURIComponent(selectedDate)}&expected_check_out_date=${encodeURIComponent(endDate)}`;
          const [roomResponse, capacityResponse] = await Promise.all([
            apiFetch(`http://localhost:5000/api/rooms?${query}`, { cache: "no-store" }),
            apiFetch("http://localhost:5000/api/rooms/capacities", { cache: "no-store" }),
          ]);
          const [roomData, capacityData] = await Promise.all([
            roomResponse.json(),
            capacityResponse.json(),
          ]);
          if (!roomResponse.ok || !capacityResponse.ok) {
            throw new Error(roomData.message || capacityData.message || "Unable to load rooms.");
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
          const nextRooms = Array.from(
            new Map<string, RoomOption>(
              (roomData.rooms ?? [])
                .filter((room: RoomOption) => room.room_status !== "STORE")
                .map((room: RoomOption) => [
                  room.id,
                  { ...room, ...capacities.get(room.id) },
                ])
            ).values()
          );
          if (!cancelled) setRooms(nextRooms);
        }
      } catch (error) {
        if (!cancelled) {
          setRooms([]);
          setReservations([]);
          setMessage(error instanceof Error ? error.message : "Unable to load data.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [operation, selectedDate, checkOutDate]);

  useEffect(() => {
    const normalized = serviceNumber.trim();
    if (isRoomLocked || normalized.length < 2) {
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const response = await apiFetch(
          `http://localhost:5000/api/bookings/family-profiles/suggestions?service_number=${encodeURIComponent(normalized)}`
        );
        const data = await response.json();
        if (!response.ok) {
          throw new Error(data.message || "Unable to load Service Number suggestions.");
        }
        const suggestions = (data.serviceNumbers ?? []) as string[];
        if (!cancelled) {
          setServiceNumberSuggestions(suggestions);
          setSuggestionsOpen(true);
          if (suggestions.includes(normalized.toUpperCase())) {
            void loadSavedProfiles(normalized);
          }
        }
      } catch (error) {
        if (!cancelled) {
          setServiceNumberSuggestions([]);
          setMessage(
            error instanceof Error
              ? error.message
              : "Unable to load Service Number suggestions."
          );
        }
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isRoomLocked, loadSavedProfiles, serviceNumber]);

  useEffect(() => {
    if (!selectedRoom || !isBedRoom(selectedRoom)) {
      return;
    }
    let cancelled = false;
    const query = `check_in_date=${encodeURIComponent(selectedDate)}&expected_check_out_date=${encodeURIComponent(
      operation === "CURRENT" ? addDays(selectedDate, 1) : checkOutDate
    )}`;
    void apiFetch(`http://localhost:5000/api/rooms/${selectedRoom.id}/beds?${query}`)
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.message || "Unable to load beds.");
        if (!cancelled) {
          setBeds(data.beds ?? []);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) setMessage(error instanceof Error ? error.message : "Unable to load beds.");
      });
    return () => {
      cancelled = true;
    };
  }, [selectedRoom, operation, selectedDate, checkOutDate]);

  const selectOperation = (next: Operation) => {
    setOperation(next);
    if (next === "ADVANCE") {
      const tomorrow = addDays(currentDate, 1);
      setDateMode("SELECT");
      setSelectedDate(tomorrow);
      setCheckOutDate(addDays(tomorrow, 1));
    } else {
      setDateMode("TODAY");
      setSelectedDate(currentDate);
      setCheckOutDate(addDays(currentDate, 1));
    }
    resetBookingFields();
  };

  const updateOccupant = (index: number, field: keyof Guest, value: string) => {
    setOccupants((current) =>
      current.map((guest, guestIndex) => {
        if (guestIndex !== index) return guest;
        if (field === "relationship" && value === "SELF") {
          return {
            ...guest,
            relationship: value,
            name: applicantName,
            mobile,
            aadhaar,
            address: applicantAddress,
            document: applicantDocument,
            hasSavedDocument: Boolean(applicantDocument),
          };
        }
        return { ...guest, [field]: value };
      })
    );
    setVerified(false);
  };

  const addOccupant = () => {
    if (guestEditingDisabled) return;
    setOccupants((current) => [...current, emptyGuest()]);
    setVerified(false);
  };

  const removeOccupant = (index: number) => {
    if (guestEditingDisabled) return;
    if (occupants.length === 1) {
      setOccupants([emptyGuest()]);
      setSelectedBedIds({});
    } else {
      const remaining = removeGuestAt(occupants, selectedBedIds, index);
      setOccupants(remaining.guests);
      setSelectedBedIds(remaining.bedIds);
    }
    setVerified(false);
  };

  const toggleSavedGuest = async (
    profile: SavedGuestProfile,
    selected: boolean
  ) => {
    if (!selected) {
      const index = occupants.findIndex((guest) => guest.familyProfileId === profile.id);
      if (index >= 0) removeOccupant(index);
      return;
    }
    if (guestEditingDisabled) return;
    if (occupants.some((guest) => guest.familyProfileId === profile.id)) return;
    let document: File | null = null;
    if (profile.has_document) {
      try {
        document = await fetchSavedProfileDocument(profile.id);
      } catch (error) {
        setMessage(
          error instanceof Error
            ? error.message
            : "Unable to retrieve the saved guest document."
        );
      }
    }
    const savedGuest: OccupantRow = {
      rowKey: ++nextOccupantKey,
      familyProfileId: profile.id,
      hasSavedDocument: profile.has_document && Boolean(document),
      name: profile.guest_name,
      gender: profile.guest_category,
      actualGender: profile.gender,
      relationship: profile.relationship,
      mobile: profile.mobile_number ?? "",
      address: profile.address ?? "",
      relationshipProofType: "",
      relationshipProofNumber: "",
      aadhaar: profile.aadhaar_number ?? "",
      document,
    };
    setOccupants((current) => {
      const emptyIndex = current.findIndex(
        (guest) =>
          !guest.name &&
          !guest.aadhaar &&
          !guest.familyProfileId &&
          !guest.relationship && !guest.gender && !guest.mobile && !guest.age && !guest.document
      );
      if (emptyIndex >= 0) {
        return current.map((guest, index) =>
          index === emptyIndex ? { ...savedGuest, rowKey: guest.rowKey } : guest
        );
      }
      return [...current, savedGuest];
    });
    setVerified(false);
  };

  const viewDocument = (file: File | null) => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    const viewer = window.open(url, "_blank", "noopener,noreferrer");
    if (!viewer) {
      setMessage("Allow pop-ups to view the selected document.");
      URL.revokeObjectURL(url);
      return;
    }
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const selectRoom = (roomId: string) => {
    setOpenRoomGroup(null);
    setSelectedRoomId(roomId);
    setBeds([]);
    setSelectedReservationId("");
    setSelectedBedIds({});
    setSelectedDetailsBedId("");
    setHoverDetails(null);
    setVerified(false);
    if (!roomId) {
      resetBookingFields();
      setMessage("Please select a room to continue.");
    } else {
      setMessage("");
      if (operation === "CHECK_IN" || operation === "CHECK_OUT") {
        const reservation = reservations.find(
          (item) => item.room_id === roomId && !item.bed_id
        );
        if (reservation) selectReservation(reservation.allotment_id);
      }
    }
  };

  const selectBed = (bedId: string) => {
    setOpenRoomGroup(null);
    const bed = beds.find((item) => item.id === bedId);
    setSelectedDetailsBedId(bedId);
    if (
      (operation === "CHECK_IN" || operation === "CHECK_OUT") &&
      bed
    ) {
      const reservation = reservations.find(
        (item) => item.bed_id === bed.id
      );
      if (reservation) selectReservation(reservation.allotment_id);
    }
    if (bed && bed.bed_status === "AVAILABLE") {
      const nextIndex = occupants.findIndex(
        (_, index) => !selectedBedIds[String(index)]
      );
      if (nextIndex >= 0) {
        setSelectedBedIds((current) => ({
          ...current,
          [String(nextIndex)]: bedId,
        }));
      }
    }
  };

  const selectReservation = (reservationId: string) => {
    const reservation = filteredReservations.find(
      (item) => item.allotment_id === reservationId
    );
    setSelectedReservationId(reservationId);
    setSelectedRoomId(reservation?.room_id ?? "");
    setVerified(false);
    setMessage("");
    if (reservation) {
      setApplicantName(reservation.booking_person_name ?? "");
      setMobile(reservation.mobile_number ?? "");
      const savedAddress = reservation.booking_person_structured_address;
      setApplicantPincode(savedAddress?.pincode ?? "");
      setApplicantLocality(savedAddress?.locality ?? reservation.booking_person_address ?? "");
      setApplicantTaluka(savedAddress?.taluka ?? "");
      setApplicantDistrict(savedAddress?.district ?? "");
      setApplicantState(savedAddress?.state ?? "");
      setPostalRecordId(savedAddress?.postalRecordId ?? "");
      setPostalRecords([]);
      setPostalStatus("");
      setGuestType(reservation.guest_type ?? "ESM");
      setOccupants([
        {
          ...emptyGuest(),
          name: reservation.guest_name,
          mobile: reservation.mobile_number ?? "",
          relationship: "SELF",
        },
      ]);
      if (reservation.is_final_checkout_group) {
        void loadCheckoutFeedback(reservation.booking_id);
      } else {
        setCheckoutFeedbackContext(null);
        setCheckoutFeedbackDraft(null);
      }
    }
  };

  const loadCheckoutFeedback = async (bookingId: string) => {
    setFeedbackLoading(true);
    setCheckoutFeedbackContext(null);
    setCheckoutFeedbackDraft(null);
    try {
      const response = await apiFetch(
        `http://localhost:5000/api/checkout-feedback/${bookingId}/context`,
        { cache: "no-store" }
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.message || "Unable to load checkout feedback.");
      }
      setCheckoutFeedbackContext(data.context as CheckoutFeedbackContext);
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Unable to load checkout feedback."
      );
    } finally {
      setFeedbackLoading(false);
    }
  };

  const saveCheckoutFeedback = async (
    values?: CheckoutFeedbackValues
  ) => {
    if (!selectedReservation) return;
    setFeedbackLoading(true);
    setMessage("");
    try {
      const response = await apiFetch(
        `http://localhost:5000/api/checkout-feedback/${selectedReservation.booking_id}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(values ? values : { skip: true }),
        }
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.message || "Unable to save checkout feedback.");
      }
      setCheckoutFeedbackContext((current) =>
        current ? { ...current, feedback: data.feedback } : current
      );
      setCheckoutFeedbackDraft(null);
      setMessage(
        values
          ? "Checkout feedback saved successfully."
          : "Checkout feedback skipped."
      );
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Unable to save checkout feedback."
      );
    } finally {
      setFeedbackLoading(false);
    }
  };

  const formValid = () => {
    if (!selectedRoom) return false;
    if (isBookingOperation) {
      if (operation === "CURRENT" && selectedDate !== currentDate) return false;
      if (operation === "ADVANCE" && selectedDate <= currentDate) return false;
      if (checkOutDate <= selectedDate) return false;
      if (
        !applicantType ||
        !serviceNumber.trim() ||
        !rank.trim() ||
        !applicantName.trim() ||
        !/^\d{10}$/.test(mobile) ||
        !/^\d{12}$/.test(aadhaar) ||
        !/^[1-9][0-9]{5}$/.test(applicantPincode) ||
        !applicantLocality.trim() ||
        !applicantDistrict.trim() ||
        !applicantState.trim()
      ) return false;
      if (!applicantDocument) return false;
      if (occupants.length > Math.min(roomCapacity, MAX_BOOKING_GUESTS)) return false;
      if (
        occupants.some(
          (guest) =>
            !guest.name.trim() ||
            !guest.gender ||
            !guest.relationship ||
            !/^\d{10}$/.test(guest.mobile) ||
            !/^\d{12}$/.test(guest.aadhaar) ||
            !guest.document ||
            guest.age === "" ||
            !Number.isInteger(Number(guest.age)) ||
            Number(guest.age) < 0 ||
            Number(guest.age) > 130
        )
      ) return false;
      if (
        isBedRoom(selectedRoom) &&
        occupants.some((_, index) => !selectedBedIds[String(index)])
      ) return false;
      if (paymentMethod !== "CASH" && !transactionNumber.trim()) return false;
      if (!Number.isFinite(total) || total <= 0) return false;
    }
    return true;
  };

  const verifyApplication = () => {
    if (!formValid()) {
      setVerified(false);
      setMessage("Complete and validate all mandatory fields.");
      return;
    }
    setVerified(true);
    setMessage("Application verified successfully.");
  };

  const book = async () => {
    if (!formValid()) {
      setMessage("Complete all mandatory fields before booking.");
      return;
    }
    const booking: BookingDraft = {
      category: categoryForRoom(selectedRoom!.category_name) as BookingDraft["category"],
      bookingType: operation === "CURRENT" ? "CURRENT" : "ADVANCE",
      serviceman: {
        number: serviceNumber,
        rank,
        name: applicantName,
        mobile,
        address: applicantAddress,
        structuredAddress: {
          pincode: applicantPincode,
          locality: applicantLocality.trim(),
          taluka: applicantTaluka.trim(),
          district: applicantDistrict.trim(),
          state: applicantState.trim(),
          postalRecordId,
        },
        aadhaar,
        applicantType,
        email,
        document: applicantDocument,
      },
      guests: occupants.map((guest) => guest.relationship !== "SELF" && !guest.relationshipProofType
        ? { ...guest, relationshipProofType: "AADHAAR CARD", relationshipProofNumber: guest.aadhaar }
        : guest),
      checkIn: `${selectedDate}T13:00`,
      checkOut: `${checkOutDate}T13:00`,
    };
    const details: DirectBookingDetails = {
      roomType: isBedRoom(selectedRoom!) ? "BED" : "ROOM",
      roomId: selectedRoom!.id,
      bedIds: selectedBedIds,
      guestType,
      paymentMethod,
      paymentReceived: true,
      transactionNumber,
      roomCategory: selectedRoom!.category_name,
    };
    setBusy(true);
    try {
      const result = await onDirectContinue(booking, details);
      if (result === false) return;
      setMessage("Booking completed successfully.");
      resetBookingFields();
      resetDependentState();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Booking failed.");
    } finally {
      setBusy(false);
    }
  };

  const performCheckIn = async () => {
    if (!selectedReservation) return;
    setBusy(true);
    try {
      const isRoomGroup = !selectedReservation.bed_id;
      const response = await apiFetch(
        isRoomGroup ? "http://localhost:5000/api/check-ins/room" : "http://localhost:5000/api/check-ins",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            isRoomGroup
              ? {
                  booking_id: selectedReservation.booking_id,
                  room_id: selectedReservation.room_id,
                  checked_in_by: user.id,
                }
              : {
                  allotment_id: selectedReservation.allotment_id,
                  booking_id: selectedReservation.booking_id,
                  guest_id: selectedReservation.guest_id,
                  room_id: selectedReservation.room_id,
                  bed_id: selectedReservation.bed_id,
                  checked_in_by: user.id,
                }
          ),
        }
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Check-in failed.");
      setMessage("Check-in completed successfully.");
      setReservations((current) =>
        current.filter((item) => item.allotment_id !== selectedReservation.allotment_id)
      );
      resetDependentState();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Check-in failed.");
    } finally {
      setBusy(false);
    }
  };

  const performCheckOut = async () => {
    if (!selectedReservation) return;
    setBusy(true);
    try {
      const isRoomGroup = !selectedReservation.bed_id;
      const response = await apiFetch(
        isRoomGroup
          ? "http://localhost:5000/api/check-outs/room"
          : "http://localhost:5000/api/check-outs",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            isRoomGroup
              ? {
                  booking_id: selectedReservation.booking_id,
                  room_id: selectedReservation.room_id,
                  checked_out_by: user.id,
                  checkout_type: checkoutType,
                  remarks: "Receptionist dashboard check-out.",
                }
              : {
                  booking_id: selectedReservation.booking_id,
                  guest_id: selectedReservation.guest_id,
                  allotment_id: selectedReservation.allotment_id,
                  checked_out_by: user.id,
                  checkout_type: checkoutType,
                  remarks: "Receptionist dashboard check-out.",
                }
          ),
        }
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Check-out failed.");
      setMessage("Check-out completed successfully.");
      setRooms((current) =>
        current.map((room) =>
          room.id === selectedReservation.room_id
            ? {
                ...room,
                room_status: "NEEDS_CLEANING",
                available_beds: 0,
              }
            : room
        )
      );
      setReservations((current) =>
        current.filter((item) => item.allotment_id !== selectedReservation.allotment_id)
      );
      resetDependentState();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Check-out failed.");
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => {
    resetBookingFields();
    resetDependentState();
  };

  const roomGroups = [
    { key: "AC", label: "AC Rooms" },
    { key: "VIP", label: "VIP Rooms" },
    { key: "NON_AC", label: "Non-AC Rooms" },
    { key: "FEMALE_DM", label: "Female DM" },
    { key: "MALE_DM_HALL", label: "Male DM / Hall" },
  ].map((group) => ({
    ...group,
    rooms: rooms
      .filter((room) => roomGroupKey(room) === group.key)
      .sort((first, second) => {
        if (
          group.key === "FEMALE_DM" ||
          group.key === "MALE_DM_HALL"
        ) {
          const genderDifference = dmSortOrder(first) - dmSortOrder(second);
          if (genderDifference !== 0) return genderDifference;
        }
        return first.room_number.localeCompare(second.room_number, undefined, {
          numeric: true,
          sensitivity: "base",
        });
      }),
  }));

  return (
    <main className="receptionist-static-dashboard">
      <header className="receptionist-static-header">
        <div>
          <span className="receptionist-static-eyebrow">Sainik Rest House</span>
          <h1>Receptionist Dashboard</h1>
        </div>
        <div className="receptionist-static-user">
          <div className="receptionist-more-options">
            <button
              type="button"
              className="receptionist-more-options-button"
              aria-label="More options"
              aria-expanded={moreOptionsOpen}
              onClick={() => setMoreOptionsOpen((current) => !current)}
            >
              <span aria-hidden="true">•••</span>
            </button>
            {moreOptionsOpen && (
              <div className="receptionist-more-options-menu">
                <button type="button" onClick={(event) => openMoreOption(event, onHousekeeping)}>Housekeeping</button>
                <button type="button" onClick={(event) => openMoreOption(event, onLostAndFound)}>Lost &amp; Found</button>
                <button type="button" onClick={(event) => openMoreOption(event, onDailyReport)}>Reports</button>
                <button type="button" onClick={(event) => openMoreOption(event, onBookingCancellation)}>Booking Cancellation</button>
                <button type="button" onClick={(event) => openMoreOption(event, onRecentBookings)}>Recent Bookings</button>
              </div>
            )}
          </div>
          <span>{user.name}</span>
          <button type="button" className="secondary-action" onClick={onLogout}>
            Logout
          </button>
        </div>
      </header>

      <nav className="receptionist-static-tabs" aria-label="Receptionist operations">
        {(Object.keys(operationLabels) as Operation[]).map((item) => (
          <button
            type="button"
            key={item}
            className={operation === item ? "active" : ""}
            onClick={() => selectOperation(item)}
          >
            {operationLabels[item]}
          </button>
        ))}
      </nav>

      <section className="receptionist-static-controls">
        <div className="receptionist-date-mode">
          <button
            type="button"
            className={dateMode === "TODAY" ? "active" : ""}
            disabled={operation === "CURRENT" || operation === "ADVANCE"}
            title={
              operation === "CURRENT"
                ? "Current Booking is available only for today."
                : operation === "ADVANCE"
                ? "Advance Booking must start from tomorrow."
                : undefined
            }
            onClick={() => {
              setDateMode("TODAY");
              setSelectedDate(currentDate);
              resetDependentState();
            }}
          >
            TODAY
          </button>
          <button
            type="button"
            className={dateMode === "SELECT" ? "active" : ""}
            disabled={operation === "CURRENT"}
            title={
              operation === "CURRENT"
                ? "Current Booking is available only for today."
                : undefined
            }
            onClick={() => setDateMode("SELECT")}
          >
            SELECT DATE
          </button>
        </div>
        {operation === "CHECK_IN" || operation === "CHECK_OUT" ? (
          <div className="receptionist-scheduled-range">
            <div>
              <span>Expected Check-in</span>
              <strong>
                {formatScheduledDateTime(
                  selectedReservation?.check_in_date,
                  "13:00"
                )}
              </strong>
            </div>
            <div>
              <span>Expected Check-out</span>
              <strong>
                {formatScheduledDateTime(
                  selectedReservation?.expected_check_out_date,
                  "13:00"
                )}
              </strong>
            </div>
          </div>
        ) : (
          <label>
            Check-in Date
            <ReceptionistDateField
              value={selectedDate}
              disabled={operation === "CURRENT" || dateMode === "TODAY"}
              min={operation === "ADVANCE" ? addDays(currentDate, 1) : undefined}
              onChange={(value) => {
                setSelectedDate(value);
                resetDependentState();
              }}
            />
          </label>
        )}
        {(operation === "CURRENT" || operation === "ADVANCE") && (
          <label>
            Check-out Date
            <ReceptionistDateField
              value={checkOutDate}
              min={addDays(selectedDate, 1)}
              onChange={(value) => {
                setCheckOutDate(value);
                resetDependentState();
              }}
            />
          </label>
        )}
        <>
            <div className="receptionist-room-groups">
              {roomGroups.map((group) => {
                const selectedInGroup =
                  selectedRoom &&
                  roomGroupKey(selectedRoom) === group.key;
                return (
                  <div className="receptionist-room-picker" key={group.key}>
                    <span>{group.label}</span>
                    <button
                      type="button"
                      className={selectedInGroup ? "selected" : ""}
                      aria-expanded={openRoomGroup === group.key}
                      onClick={() =>
                        setOpenRoomGroup((current) =>
                          current === group.key ? null : group.key
                        )
                      }
                    >
                      {selectedInGroup
                        ? selectedRoom?.room_number
                        : "Select room"}
                    </button>
                    {openRoomGroup === group.key && (
                      <div className="receptionist-room-options" role="listbox">
                        {group.rooms.map((room) => {
                          const status = room.room_status.toUpperCase();
                          const occupied = status === "OCCUPIED";
                          const booked = status === "BOOKED";
                          const needsCleaning =
                            status === "NEEDS_CLEANING" ||
                            status === "CLEANING";
                          return (
                            <button
                              type="button"
                              role="option"
                              aria-selected={room.id === selectedRoomId}
                              className={
                                occupied
                                  ? "occupied"
                                  : booked
                                  ? "booked"
                                  : needsCleaning
                                  ? "needs-cleaning"
                                  : "available"
                              }
                              key={room.id}
                              disabled={
                                room.is_other_authority_room || booked
                              }
                              onMouseEnter={(event) => {
                                if (occupied) {
                                  showHoverDetails(event, room, null);
                                }
                              }}
                              onMouseMove={(event) => {
                                if (occupied) {
                                  showHoverDetails(event, room, null);
                                }
                              }}
                              onMouseLeave={() => setHoverDetails(null)}
                              onFocus={(event) => {
                                if (occupied) {
                                  showHoverDetails(event, room, null);
                                }
                              }}
                              onBlur={() => setHoverDetails(null)}
                              onClick={() => selectRoom(room.id)}
                            >
                              <strong>{room.room_number}</strong>
                              <span>
                                {room.is_other_authority_room
                                  ? "Authority approval required"
                                  : roomStatusLabel(room)}
                                {" · Capacity "}
                                {room.room_capacity ??
                                  room.bed_capacity ??
                                  room.total_beds}
                                {(group.key === "FEMALE_DM" ||
                                  group.key === "MALE_DM_HALL") &&
                                  ` · ${roomGender(room)}`}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {isBedRoom(selectedRoom) && (
              <div className="receptionist-bed-picker">
                <span>Bed / Seat</span>
                <button
                  type="button"
                  aria-expanded={openRoomGroup === "BEDS"}
                  onClick={() =>
                    setOpenRoomGroup((current) =>
                      current === "BEDS" ? null : "BEDS"
                    )
                  }
                >
                  {selectedDetailsBed
                    ? `Bed ${selectedDetailsBed.bed_number}`
                    : "Select bed"}
                </button>
                {openRoomGroup === "BEDS" && (
                  <div className="receptionist-room-options" role="listbox">
                    {beds.map((bed) => {
                      const status = bed.bed_status.toUpperCase();
                      const occupied = status === "OCCUPIED";
                      const booked =
                        isBookingOperation &&
                        (status === "RESERVED" ||
                          status === "BOOKED" ||
                          status === "OCCUPIED");
                      return (
                        <button
                          type="button"
                          role="option"
                          aria-selected={bed.id === selectedDetailsBedId}
                          className={
                            occupied
                              ? "occupied"
                              : booked
                              ? "booked"
                              : "available"
                          }
                          key={bed.id}
                          disabled={booked}
                          onMouseEnter={(event) => {
                            if (occupied) {
                              showHoverDetails(event, null, bed);
                            }
                          }}
                          onMouseMove={(event) => {
                            if (occupied) {
                              showHoverDetails(event, null, bed);
                            }
                          }}
                          onMouseLeave={() => setHoverDetails(null)}
                          onFocus={(event) => {
                            if (occupied) {
                              showHoverDetails(event, null, bed);
                            }
                          }}
                          onBlur={() => setHoverDetails(null)}
                          onClick={() => {
                            selectBed(bed.id);
                          }}
                        >
                          <strong>Bed {bed.bed_number}</strong>
                          <span>
                            {booked
                              ? "Booked"
                              : occupied
                              ? "Occupied"
                              : bed.bed_status}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
        </>
        {hoverDetails && hoverAssignment && (
          <div
            className="receptionist-occupancy-details"
            role="region"
            aria-label="Occupied room details"
            style={{ left: hoverDetails.x, top: hoverDetails.y }}
          >
            <div className="receptionist-occupancy-details-heading">
              <strong>
                {hoverDetails.bed
                  ? `Bed ${hoverDetails.bed.bed_number}`
                  : hoverDetails.room?.room_number}
              </strong>
              <span>Occupied</span>
            </div>
            <dl>
              <div>
                <dt>Guest</dt>
                <dd>
                  {hoverAssignment.booking_person_name ||
                    hoverAssignment.guest_name ||
                    "Not available"}
                </dd>
              </div>
              <div>
                <dt>Mobile</dt>
                <dd>
                  {hoverAssignment.booking_person_mobile ||
                    hoverAssignment.mobile_number ||
                    "Not available"}
                </dd>
              </div>
              <div>
                <dt>Room / Bed</dt>
                <dd>
                  {hoverDetails.room?.room_number ||
                    selectedRoom?.room_number}
                  {hoverDetails.bed
                    ? ` · Bed ${hoverDetails.bed.bed_number}`
                    : ""}
                </dd>
              </div>
              <div>
                <dt>Occupants</dt>
                <dd>{hoverOccupants.join(", ") || "Not available"}</dd>
              </div>
              <div>
                <dt>Check-in</dt>
                <dd>
                  {formatDateTime(
                    hoverAssignment.check_in_date,
                    hoverAssignment.check_in_time,
                    "13:00"
                  )}
                </dd>
              </div>
              <div>
                <dt>Expected Check-out</dt>
                <dd>
                  {formatDateTime(
                    hoverAssignment.expected_check_out_date,
                    hoverAssignment.expected_check_out_time,
                    "13:00"
                  )}
                </dd>
              </div>
            </dl>
          </div>
        )}
        <div className={`receptionist-room-state ${selectedRoom ? "active" : ""}`}>
          <span>{selectedRoom ? selectedRoom.room_status : "NO ROOM SELECTED"}</span>
          <strong>{selectedRoom ? `${selectedRoom.room_number} · ${selectedRoom.category_name}` : "Select a room to continue"}</strong>
          {selectedRoom && <small>Capacity {roomCapacity} · ₹{Number.isFinite(total) ? total : 0}</small>}
        </div>
      </section>

      <section className="receptionist-static-status" aria-live="polite">
        {loading ? "Loading current data…" : message || (isRoomLocked
          ? "Please select a room to continue."
          : isBookingOperation
          ? "Room selected. Complete the booking details."
          : "Reservation selected. Review details and continue.")}
      </section>

      <section className="receptionist-static-workspace">
        <div className="receptionist-applicant-panel">
          <h2>{isBookingOperation ? "Applicant Details" : "Booking Details"}</h2>
          <div className="receptionist-field-grid applicant-grid">
            <label>
              Applicant Type
              <select
                value={applicantType}
                disabled={isRoomLocked || !isBookingOperation}
                onChange={(event) => setApplicantType(event.target.value)}
              >
                <option value="EX_SERVICEMAN">Ex-Serviceman</option>
                <option value="SERVING">Serving</option>
                <option value="CIVILIAN">Civilian</option>
              </select>
            </label>
            <label>
              Service / Registration No.
              <div className="receptionist-service-number">
                <input
                  value={serviceNumber}
                  disabled={isRoomLocked || !isBookingOperation}
                  onFocus={() => setSuggestionsOpen(true)}
                  onBlur={() =>
                    window.setTimeout(() => setSuggestionsOpen(false), 150)
                  }
                  onChange={(event) => {
                    setServiceNumber(event.target.value);
                    setLoadedProfileNumber("");
                    setSavedGuestProfiles([]);
                    setSuggestionsOpen(true);
                  }}
                />
                {suggestionsOpen && serviceNumberSuggestions.length > 0 && (
                  <div className="receptionist-service-suggestions" role="listbox">
                    {serviceNumberSuggestions.map((suggestion) => (
                      <button
                        type="button"
                        role="option"
                        key={suggestion}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => {
                          setServiceNumber(suggestion);
                          setSuggestionsOpen(false);
                          void loadSavedProfiles(suggestion);
                        }}
                      >
                        {suggestion}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </label>
            <label>
              Rank
              <input value={rank} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => setRank(event.target.value)} />
            </label>
            <label>
              Full Name
              <input value={applicantName} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => setApplicantName(event.target.value)} />
            </label>
            <label>
              Mobile
              <input inputMode="numeric" maxLength={10} value={mobile} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => setMobile(event.target.value.replace(/\D/g, ""))} />
            </label>
            <label>
              Aadhaar
              <input inputMode="numeric" maxLength={12} value={aadhaar} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => setAadhaar(event.target.value.replace(/\D/g, ""))} />
            </label>
            <div className="wide receptionist-applicant-address">
              <div className="receptionist-address-heading">
                <span>Address</span>
                <small role="status" aria-live="polite">{postalStatus}</small>
              </div>
              <div className="receptionist-applicant-address-fields">
                <label>
                  PIN Code
                  <input
                    aria-label="Applicant PIN Code"
                    inputMode="numeric"
                    maxLength={6}
                    value={applicantPincode}
                    disabled={isRoomLocked || !isBookingOperation}
                    onChange={(event) => {
                      const pin = event.target.value.replace(/\D/g, "").slice(0, 6);
                      postalRequest.current += 1;
                      setApplicantPincode(pin);
                      setApplicantLocality("");
                      setApplicantTaluka("");
                      setApplicantDistrict("");
                      setApplicantState("");
                      setPostalRecordId("");
                      setPostalRecords([]);
                      setPostalStatus(pin && !/^[1-9][0-9]{5}$/.test(pin) ? "Enter a valid 6-digit PIN" : "");
                      setVerified(false);
                    }}
                  />
                </label>
                <label>
                  Village / City / Locality / Post Office
                  <input
                    aria-label="Applicant locality or post office"
                    list="applicant-post-offices"
                    value={applicantLocality}
                    disabled={isRoomLocked || !isBookingOperation || !/^[1-9][0-9]{5}$/.test(applicantPincode)}
                    placeholder="Search or enter manually"
                    onChange={(event) => {
                      const value = event.target.value;
                      const record = postalRecords.find((item) => uniquePostalLabel(item, postalRecords) === value);
                      if (value === "Other / Enter Manually") {
                        setPostalRecordId("");
                        setApplicantLocality("");
                        setApplicantTaluka("");
                        setApplicantDistrict("");
                        setApplicantState("");
                      } else if (record) {
                        setPostalRecordId(String(record.id));
                        setApplicantLocality(postalLocality(record));
                        setApplicantTaluka(record.taluka || "");
                        setApplicantDistrict(record.district || "");
                        setApplicantState(record.state || "");
                      } else {
                        setPostalRecordId("");
                        setApplicantLocality(value);
                      }
                      setVerified(false);
                    }}
                  />
                  <datalist id="applicant-post-offices">
                    {postalRecords.map((record) => <option key={record.id} value={uniquePostalLabel(record, postalRecords)} />)}
                    <option value="Other / Enter Manually" />
                  </datalist>
                </label>
                <label>
                  Taluka / Sub-District
                  <input aria-label="Applicant taluka or sub-district" value={applicantTaluka}
                    disabled={isRoomLocked || !isBookingOperation || !/^[1-9][0-9]{5}$/.test(applicantPincode)}
                    onChange={(event) => { setApplicantTaluka(event.target.value); setVerified(false); }} />
                </label>
                <label>
                  District
                  <input aria-label="Applicant district" value={applicantDistrict}
                    disabled={isRoomLocked || !isBookingOperation || !/^[1-9][0-9]{5}$/.test(applicantPincode)}
                    onChange={(event) => { setApplicantDistrict(event.target.value); setVerified(false); }} />
                </label>
                <label>
                  State / Union Territory
                  <input aria-label="Applicant state or union territory" value={applicantState}
                    disabled={isRoomLocked || !isBookingOperation || !/^[1-9][0-9]{5}$/.test(applicantPincode)}
                    onChange={(event) => { setApplicantState(event.target.value); setVerified(false); }} />
                </label>
              </div>
            </div>
            <label>
              Email
              <input type="email" value={email} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => setEmail(event.target.value)} />
            </label>
            <label>
              Occupancy Category
              <select
                value={guestType}
                disabled={isRoomLocked || !isBookingOperation}
                onChange={(event) => setGuestType(event.target.value as typeof guestType)}
              >
                <option value="ESM">Ex-Serviceman</option>
                <option value="SERVING">Serving</option>
                <option value="CIVILIAN">Civilian</option>
              </select>
            </label>
            <label>
              Children Below 12
              <input
                type="number"
                min="0"
                max="10"
                value={childrenBelowTwelve}
                disabled={isRoomLocked || !isBookingOperation}
                onChange={(event) => setChildrenBelowTwelve(event.target.value)}
              />
            </label>
            <label className="wide receptionist-document-field">
              Applicant ID Document *
              <input
                type="file"
                accept="application/pdf,image/jpeg,image/png"
                disabled={isRoomLocked || !isBookingOperation}
                onChange={(event) => {
                  const file = event.target.files?.[0] ?? null;
                  if (file && file.size > 5 * 1024 * 1024) {
                    setMessage("Each document must be 5 MB or smaller.");
                    event.target.value = "";
                    setApplicantDocument(null);
                    return;
                  }
                  setApplicantDocument(file);
                  setVerified(false);
                }}
              />
              <small>{applicantDocument?.name ?? "PDF, JPG or PNG"}</small>
              {applicantDocument && (
                <button
                  type="button"
                  className="receptionist-document-view"
                  onClick={() => viewDocument(applicantDocument)}
                >
                  View Document
                </button>
              )}
            </label>
          </div>
        </div>

        <div className="receptionist-occupants-panel" ref={occupantsPanelRef}>
          <div className="receptionist-panel-heading">
            <h2>Guest / Occupant Details</h2>
            <div className="receptionist-guest-actions">
              <span className="receptionist-guest-limit" role="status" aria-live="polite">
                {!guestEditingDisabled && guestRowsCompressed ? "Guest rows are compressed. Enlarge the window for readability." :
                  !guestEditingDisabled && occupants.some((guest) => guest.relationship && guest.relationship !== "SELF" && !guest.relationshipProofType) ? "Use Aadhaar as proof for other guests." : ""}
              </span>
              <button type="button" className="receptionist-add-guest" disabled={guestEditingDisabled} onClick={addOccupant}>+ Add Guest</button>
            </div>
          </div>
          {savedGuestProfiles.length > 0 && (
            <div className="receptionist-saved-guests">
              <span>Saved occupants</span>
              {savedGuestProfiles.map((profile) => {
                const selected = occupants.some(
                  (guest) => guest.familyProfileId === profile.id
                );
                return (
                  <label key={profile.id}>
                    <input
                      type="checkbox"
                      checked={selected}
                      disabled={guestEditingDisabled}
                      onChange={(event) =>
                        void toggleSavedGuest(profile, event.target.checked)
                      }
                    />
                    {profile.guest_name} · {profile.relationship}
                  </label>
                );
              })}
            </div>
          )}
          <div className={`receptionist-occupant-table${savedGuestProfiles.length > 0 ? " has-saved-guests" : ""}`} style={{ "--guest-count": occupants.length, maxHeight: `${18 + occupants.length * 33}px` } as React.CSSProperties}>
            <div
              className={`receptionist-occupant-row header${isBedRoom(selectedRoom!) ? " has-bed" : ""}`}
            >
              <span>Relationship</span><span>Name</span><span>Age</span><span>Gender</span><span>Aadhaar</span><span>Mobile</span><span>Document</span>
              {isBedRoom(selectedRoom!) && <span>Bed</span>}
              <span aria-hidden="true" />
            </div>
            {occupants.map((guest, index) => (
              <div
                className={`receptionist-occupant-row${isBedRoom(selectedRoom!) ? " has-bed" : ""}`}
                key={guest.rowKey}
              >
                <select aria-label={`Occupant ${index + 1} relationship`} value={guest.relationship} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => updateOccupant(index, "relationship", event.target.value)}>
                  <option value="">Select</option><option value="SELF">Self</option><option value="WIFE">Wife</option><option value="CHILD">Child</option><option value="GUEST">Guest</option>
                </select>
                <input aria-label={`Occupant ${index + 1} name`} value={guest.name} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => updateOccupant(index, "name", event.target.value)} />
                <input aria-label={`Occupant ${index + 1} age`} type="number" min="0" max="130" value={guest.age ?? ""} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => updateOccupant(index, "age", event.target.value)} />
                <select aria-label={`Occupant ${index + 1} gender`} value={guest.gender} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => updateOccupant(index, "gender", event.target.value)}>
                  <option value="">Select</option><option value="MALE">Male</option><option value="FEMALE">Female</option>
                </select>
                <input aria-label={`Occupant ${index + 1} aadhaar`} title="For other occupants, this Aadhaar number is submitted as Aadhaar-card proof." inputMode="numeric" maxLength={12} value={guest.aadhaar} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => updateOccupant(index, "aadhaar", event.target.value.replace(/\D/g, ""))} />
                <input aria-label={`Occupant ${index + 1} mobile`} inputMode="numeric" maxLength={10} value={guest.mobile} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => updateOccupant(index, "mobile", event.target.value.replace(/\D/g, ""))} />
                <div className="receptionist-occupant-document">
                  <input
                    aria-label={`Occupant ${index + 1} ID document`}
                    type="file"
                    accept="application/pdf,image/jpeg,image/png"
                    disabled={isRoomLocked || !isBookingOperation}
                    title={guest.document?.name ?? "Upload ID document"}
                    onChange={(event) => {
                      const file = event.target.files?.[0] ?? null;
                      if (file && file.size > 5 * 1024 * 1024) {
                        setMessage("Each document must be 5 MB or smaller.");
                        event.target.value = "";
                        setOccupants((current) =>
                          current.map((item, itemIndex) =>
                            itemIndex === index
                              ? { ...item, document: null }
                              : item
                          )
                        );
                        return;
                      }
                      setOccupants((current) =>
                        current.map((item, itemIndex) =>
                          itemIndex === index
                            ? { ...item, document: file }
                            : item
                        )
                      );
                      setVerified(false);
                    }}
                  />
                  {guest.document && (
                    <button
                      type="button"
                      onClick={() => viewDocument(guest.document ?? null)}
                    >
                      View
                    </button>
                  )}
                </div>
                {isBedRoom(selectedRoom!) && (
                  <select
                    aria-label={`Occupant ${index + 1} bed`}
                    value={selectedBedIds[String(index)] ?? ""}
                    disabled={isRoomLocked || !isBookingOperation}
                    onChange={(event) => setSelectedBedIds((current) => ({ ...current, [String(index)]: event.target.value }))}
                  >
                    <option value="">Select bed</option>
                    {beds.map((bed) => (
                      <option key={bed.id} value={bed.id} disabled={bed.bed_status !== "AVAILABLE" || Object.entries(selectedBedIds).some(([key, value]) => key !== String(index) && value === bed.id)}>
                        Bed {bed.bed_number}
                      </option>
                    ))}
                  </select>
                )}
                {index > 0 ? (
                  <button type="button" className="receptionist-remove-guest" aria-label={`Remove occupant ${index + 1}`} title="Remove guest" disabled={guestEditingDisabled} onClick={() => removeOccupant(index)}>−</button>
                ) : <span aria-hidden="true" />}
              </div>
            ))}
          </div>
        </div>

        <aside className="receptionist-payment-panel">
          <h2>Payment & Amount</h2>
          <div className="receptionist-payment-summary">
            <div><span>Room Rent / Day</span><strong>₹{Number.isFinite(rate) ? rate : 0}</strong></div>
            <div><span>Stay Days</span><strong>{stayDays}</strong></div>
            <div><span>Total Rent</span><strong>₹{Number.isFinite(total) ? total : 0}</strong></div>
          </div>
          <label>
            Payment Method
            <select value={paymentMethod} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => setPaymentMethod(event.target.value as typeof paymentMethod)}>
              <option value="CASH">Cash</option><option value="UPI">UPI</option><option value="CHEQUE">Cheque</option>
            </select>
          </label>
          {paymentMethod !== "CASH" && (
            <label>
              Transaction / Cheque No.
              <input value={transactionNumber} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => setTransactionNumber(event.target.value)} />
            </label>
          )}
          {operation === "CHECK_OUT" && (
            <label>
              Check-out Type
              <select
                value={checkoutType}
                disabled={!selectedReservation}
                onChange={(event) =>
                  setCheckoutType(event.target.value as typeof checkoutType)
                }
              >
                <option value="SCHEDULED">Scheduled</option>
                <option value="PRE_CHECKOUT">Pre Check-out</option>
                <option value="DELAYED_CHECKOUT">Delayed Check-out</option>
              </select>
            </label>
          )}
          <label className="receptionist-verification">
            <input type="checkbox" checked={verified} disabled={isRoomLocked || !isBookingOperation} onChange={(event) => setVerified(event.target.checked)} />
            Application verified
          </label>
        </aside>
      </section>

      <footer className="receptionist-static-actions">
        <span className={verified ? "verified" : ""}>{verified ? "Application verified" : "Verification pending"}</span>
        <button type="button" className="secondary-action" disabled={isRoomLocked || !isBookingOperation || busy} onClick={cancel}>Cancel</button>
        <button type="button" className="secondary-action" disabled={isRoomLocked || !isBookingOperation || busy} onClick={verifyApplication}>Verify Application</button>
        <button type="button" className="secondary-action" disabled={isRoomLocked || !isBookingOperation || busy} onClick={() => window.print()}>Print Application</button>
        <button type="button" className="primary-action" disabled={isRoomLocked || !isBookingOperation || !formValid() || busy} onClick={() => void book()}>Book</button>
        <button type="button" className="primary-action" disabled={operation !== "CHECK_IN" || !selectedReservation || busy} onClick={() => void performCheckIn()}>Check-in</button>
        <button type="button" className="primary-action" disabled={operation !== "CHECK_OUT" || !selectedReservation || feedbackRequired || busy} onClick={() => void performCheckOut()}>Check-out</button>
      </footer>
      <article className="receptionist-application-print">
        <h1>ESM Rest House — Booking Application</h1>
        <p><strong>Applicant:</strong> {rank} {applicantName}</p>
        <p><strong>Service Number:</strong> {serviceNumber}</p>
        <p><strong>Mobile:</strong> {mobile}</p>
        <p><strong>Address:</strong> {applicantAddress}</p>
        <p><strong>Room:</strong> {selectedRoom?.room_number} &nbsp; <strong>Dates:</strong> {selectedDate} to {checkOutDate}</p>
        <h2>Occupants</h2>
        {occupants.map((guest, index) => <p key={index}>{index + 1}. {guest.name} — {guest.relationship}</p>)}
        <p><strong>Payment:</strong> {paymentMethod} &nbsp; <strong>Total:</strong> {Number.isFinite(total) ? total : 0}</p>
      </article>
      {operation === "CHECK_OUT" &&
        selectedReservation?.is_final_checkout_group &&
        !checkoutFeedbackContext?.feedback && (
          <div
            className="receptionist-feedback-overlay"
            role="dialog"
            aria-modal="true"
            aria-label="Final checkout guest feedback"
          >
            <div className="receptionist-feedback-dialog">
              {feedbackLoading && !checkoutFeedbackContext ? (
                <p>Loading checkout feedback form...</p>
              ) : checkoutFeedbackContext ? (
                <CheckoutFeedback
                  context={checkoutFeedbackContext}
                  loading={feedbackLoading}
                  draft={checkoutFeedbackDraft}
                  onDraftChange={setCheckoutFeedbackDraft}
                  onBack={resetDependentState}
                  onSubmit={(values) => void saveCheckoutFeedback(values)}
                  onSkip={() => void saveCheckoutFeedback()}
                />
              ) : (
                <div className="receptionist-feedback-error">
                  <p>Unable to load the checkout feedback form.</p>
                  <button
                    type="button"
                    onClick={() =>
                      void loadCheckoutFeedback(selectedReservation.booking_id)
                    }
                  >
                    Retry
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
    </main>
  );
}

export default ReceptionistDashboard;
