import { useEffect, useState } from "react";
import { apiFetch } from "../api";
import Accordion from "../components/Accordion";
import { useLanguage } from "../i18n/LanguageContext";
import "../App.css";

interface RoomRateCard {
  id: string;
  room_number: string;
  category_name: string;
  total_beds: number;
  is_bookable: boolean;
  gender_restriction: GenderRestriction;
  room_note: string | null;
  room_capacity: number | string | null;
  bed_capacity: number | string | null;
  esm_room_rate: number | string | null;
  serving_room_rate: number | string | null;
  civilian_room_rate: number | string | null;
  is_under_maintenance: boolean;
}

type DelayedCheckoutRateCategory = "AC" | "NAC" | "VIP";

type DelayedCheckoutRateDraft = Record<DelayedCheckoutRateCategory, string>;

const delayedCheckoutRateCategories: Array<{
  key: DelayedCheckoutRateCategory;
  title: string;
  titleMr: string;
  appliesTo: string;
  appliesToMr: string;
}> = [
  {
    key: "AC",
    title: "AC",
    titleMr: "AC",
    appliesTo: "All AC rooms",
    appliesToMr: "सर्व AC खोल्या",
  },
  {
    key: "NAC",
    title: "NAC",
    titleMr: "NAC",
    appliesTo: "All NAC rooms",
    appliesToMr: "सर्व NAC खोल्या",
  },
  {
    key: "VIP",
    title: "VIP",
    titleMr: "VIP",
    appliesTo: "All VIP rooms",
    appliesToMr: "सर्व VIP खोल्या",
  },
];

type EditableRateField =
  | "room_capacity"
  | "bed_capacity"
  | "esm_room_rate"
  | "serving_room_rate"
  | "civilian_room_rate";

type GenderRestriction = "ANY" | "MALE" | "FEMALE";

type RoomGroup = "AC" | "NAC" | "DM" | "HALL" | "VIP" | "OTHER";
type ManagedRoomGroup = "AC" | "NAC";

interface NewRoomDraft {
  room_number: string;
  room_capacity: string;
  bed_capacity: string;
  esm_room_rate: string;
  serving_room_rate: string;
  civilian_room_rate: string;
  availability: "AVAILABLE" | "NOT_BOOKABLE" | "MAINTENANCE";
}

const emptyNewRoomDraft = (): NewRoomDraft => ({
  room_number: "",
  room_capacity: "1",
  bed_capacity: "1",
  esm_room_rate: "",
  serving_room_rate: "",
  civilian_room_rate: "",
  availability: "AVAILABLE",
});

type RoomIdentityCategory = "AC" | "NAC" | "DM" | "HALL" | "VIP" | "OTHER";

const roomIdentityCategoryOptions: Array<{
  value: RoomIdentityCategory;
  label: string;
}> = [
  { value: "AC", label: "AC" },
  { value: "NAC", label: "NAC" },
  { value: "DM", label: "DM / Dormitory" },
  { value: "HALL", label: "HALL" },
  { value: "VIP", label: "VIP" },
  { value: "OTHER", label: "OTHER" },
];

const roomIdentityApiCategory: Record<RoomIdentityCategory, string> = {
  AC: "AC",
  NAC: "NON_AC",
  DM: "DORMITORY",
  HALL: "HALL",
  VIP: "VIP",
  OTHER: "OTHER",
};

interface CustomizeRatesProps {
  onBack: () => void;
}

const categoryOrder: RoomGroup[] = ["AC", "NAC", "DM", "HALL", "VIP", "OTHER"];

const fields: {
  key: EditableRateField;
  label: string;
  min: string;
  step: string;
}[] = [
  { key: "room_capacity", label: "Room capacity", min: "1", step: "1" },
  { key: "bed_capacity", label: "Bed capacity", min: "0", step: "1" },
  {
    key: "esm_room_rate",
    label: "ESM rate",
    min: "0.01",
    step: "0.01",
  },
  {
    key: "serving_room_rate",
    label: "Serving rate",
    min: "0.01",
    step: "0.01",
  },
  {
    key: "civilian_room_rate",
    label: "Civilian rate",
    min: "0.01",
    step: "0.01",
  },
];

const dmRateFields = fields.filter(
  (
    field
  ): field is (typeof fields)[number] & {
    key: "esm_room_rate" | "serving_room_rate" | "civilian_room_rate";
  } =>
    field.key === "esm_room_rate" ||
    field.key === "serving_room_rate" ||
    field.key === "civilian_room_rate"
);

const getRoomGroup = (room: RoomRateCard): RoomGroup => {
  const category = room.category_name.trim().toUpperCase().replace(/[\s-]+/g, "_");
  const number = room.room_number.trim().toUpperCase();
  if (category === "VIP" || category.includes("VIP")) {
    return "VIP";
  }
  if (
    category === "DORMITORY" ||
    category === "DM" ||
    category.includes("DORMITORY")
  ) {
    return "DM";
  }
  if (category === "HALL") return "HALL";
  if (
    category === "NAC" ||
    category === "NON_AC" ||
    category.includes("NON_AC")
  ) {
    return "NAC";
  }
  if (category === "AC" || category.startsWith("AC_")) {
    return "AC";
  }
  if (category === "OTHER") return "OTHER";
  if (number.startsWith("VIP")) return "VIP";
  if (number.startsWith("DM")) return "DM";
  if (number.startsWith("HALL")) return "HALL";
  if (number.startsWith("NAC")) return "NAC";
  if (number.startsWith("AC")) return "AC";
  return "OTHER";
};

const sameOptionalRate = (
  rooms: RoomRateCard[],
  field: "esm_room_rate" | "serving_room_rate" | "civilian_room_rate"
): boolean => {
  if (rooms.length < 2) return true;
  const first = rooms[0][field];
  return rooms.every((room) => String(room[field] ?? "") === String(first ?? ""));
};

const isValidRoomNumber = (roomNumber: string): boolean =>
  /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,19}$/.test(roomNumber.trim());

function CustomizeRates({ onBack }: CustomizeRatesProps) {
  const { language } = useLanguage();
  const isMarathi = language === "mr";
  const tr = (english: string, marathi: string) =>
    isMarathi ? marathi : english;

  const [rooms, setRooms] = useState<RoomRateCard[]>([]);
  const [addingRoom, setAddingRoom] = useState<Record<ManagedRoomGroup, boolean>>({
    AC: false,
    NAC: false,
  });
  const [newRoomDrafts, setNewRoomDrafts] = useState<
    Partial<Record<ManagedRoomGroup, NewRoomDraft>>
  >({});
  const [removingRoom, setRemovingRoom] = useState<
    Record<ManagedRoomGroup, boolean>
  >({ AC: false, NAC: false });
  const [removeRoomIds, setRemoveRoomIds] = useState<
    Record<ManagedRoomGroup, string>
  >({ AC: "", NAC: "" });
  const [delayedCheckoutRates, setDelayedCheckoutRates] =
    useState<DelayedCheckoutRateDraft>({
      AC: "0",
      NAC: "0",
      VIP: "0",
    });
  const [delayedCheckoutGraceMinutes, setDelayedCheckoutGraceMinutes] = useState("20");
  const [identityDrafts, setIdentityDrafts] = useState<
    Record<string, { room_number: string; category: RoomIdentityCategory }>
  >({});
  const [dmRates, setDmRates] = useState({
    esm_room_rate: "",
    serving_room_rate: "",
    civilian_room_rate: "",
  });
  const [dmRatesDiffer, setDmRatesDiffer] = useState(false);
  const [loading, setLoading] = useState(true);
  const [openAccordion, setOpenAccordion] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let cancelled = false;

    const loadRates = async () => {
      try {
        const [response, delayedRatesResponse] = await Promise.all([
          apiFetch("http://localhost:5000/api/rooms/rate-card"),
          apiFetch("http://localhost:5000/api/rooms/delayed-checkout-rates"),
        ]);
        const [data, delayedRatesData] = await Promise.all([
          response.json(),
          delayedRatesResponse.json(),
        ]);
        if (!response.ok || !data.success) {
          throw new Error(data.message || "Unable to load room rates.");
        }
        if (
          !delayedRatesResponse.ok ||
          !delayedRatesData.success ||
          typeof delayedRatesData.rates !== "object" ||
          delayedRatesData.rates === null ||
          !Number.isSafeInteger(Number(delayedRatesData.gracePeriodMinutes))
        ) {
          throw new Error(
            delayedRatesData.message ||
              "Unable to load delayed check-out rates."
          );
        }
        if (!cancelled) {
          const loadedRooms: RoomRateCard[] = Array.isArray(data.rooms)
            ? data.rooms
            : [];
          setDelayedCheckoutRates(
            Object.fromEntries(
              delayedCheckoutRateCategories.map(({ key }) => [
                key,
                String(delayedRatesData.rates[key] ?? 0),
              ])
            ) as DelayedCheckoutRateDraft
          );
          setDelayedCheckoutGraceMinutes(String(delayedRatesData.gracePeriodMinutes));
          setRooms(
            loadedRooms.sort((a, b) =>
              a.room_number.localeCompare(b.room_number, undefined, {
                numeric: true,
                sensitivity: "base",
              })
            )
          );
          const dmRooms = loadedRooms.filter(
            (room) => getRoomGroup(room) === "DM" && room.is_bookable
          );
          const ratesAreConsistent =
            sameOptionalRate(dmRooms, "esm_room_rate") &&
            sameOptionalRate(dmRooms, "serving_room_rate") &&
            sameOptionalRate(dmRooms, "civilian_room_rate");
          setDmRatesDiffer(!ratesAreConsistent);
          setDmRates({
            esm_room_rate: ratesAreConsistent
              ? String(dmRooms[0]?.esm_room_rate ?? "")
              : "",
            serving_room_rate: ratesAreConsistent
              ? String(dmRooms[0]?.serving_room_rate ?? "")
              : "",
            civilian_room_rate: ratesAreConsistent
              ? String(dmRooms[0]?.civilian_room_rate ?? "")
              : "",
          });
          setError("");
        }
      } catch (loadError) {
        if (!cancelled) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : "Unable to load room rates."
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void loadRates();
    return () => {
      cancelled = true;
    };
  }, []);

  const groupedRooms = categoryOrder
    .map((group) => ({
      group,
      rooms: rooms.filter((room) => getRoomGroup(room) === group),
    }))
    .filter(
      ({ group, rooms: groupRooms }) =>
        groupRooms.length > 0 || ["AC", "NAC", "DM", "HALL"].includes(group)
    );

  const toggleAccordion = (sectionId: string) => {
    setOpenAccordion((current) => (current === sectionId ? null : sectionId));
  };

  const updateRoom = (
    roomId: string,
    field: EditableRateField,
    value: string
  ) => {
    setRooms((current) =>
      current.map((room) =>
        room.id === roomId
          ? { ...room, [field]: value === "" ? null : value }
          : room
      )
    );
    setMessage("");
  };

  const openRoomDraft = (group: ManagedRoomGroup) => {
    setNewRoomDrafts((current) => ({
      ...current,
      [group]: current[group] ?? emptyNewRoomDraft(),
    }));
    setAddingRoom((current) => ({ ...current, [group]: true }));
    setMessage("");
    setError("");
  };

  const updateNewRoomDraft = (
    group: ManagedRoomGroup,
    field: keyof NewRoomDraft,
    value: string
  ) => {
    setNewRoomDrafts((current) => ({
      ...current,
      [group]: {
        ...(current[group] ?? emptyNewRoomDraft()),
        [field]: value,
      },
    }));
    setMessage("");
  };

  const saveNewRoom = async (group: ManagedRoomGroup) => {
    const draft = newRoomDrafts[group];
    if (!draft) return;
    const roomCapacity = Number(draft.room_capacity);
    const bedCapacity = Number(draft.bed_capacity);
    if (
      !isValidRoomNumber(draft.room_number) ||
      !Number.isInteger(roomCapacity) ||
      roomCapacity < 1 ||
      !Number.isInteger(bedCapacity) ||
      bedCapacity < 0 ||
      (draft.availability !== "NOT_BOOKABLE" && bedCapacity < 1)
    ) {
      setError(
        tr(
          "Use a valid room number of up to 20 letters, numbers, spaces, periods, hyphens or underscores, and valid capacities. A bookable room needs at least one bed.",
          "खोली क्रमांक आणि योग्य खोली व बेड क्षमता भरा. बुकिंगसाठी उपलब्ध खोलीत किमान एक बेड हवा."
        )
      );
      return;
    }

    const key = `create-room:${group}`;
    setSavingKey(key);
    setMessage("");
    setError("");
    try {
      const response = await apiFetch("http://localhost:5000/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          room_number: draft.room_number.trim(),
          category: group,
          room_capacity: roomCapacity,
          bed_capacity: bedCapacity,
          esm_room_rate: draft.esm_room_rate || null,
          serving_room_rate: draft.serving_room_rate || null,
          civilian_room_rate: draft.civilian_room_rate || null,
          is_bookable: draft.availability !== "NOT_BOOKABLE",
          is_under_maintenance: draft.availability === "MAINTENANCE",
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.success || !data.room) {
        throw new Error(data.message || "Unable to add this room.");
      }
      setRooms((current) =>
        [...current, data.room as RoomRateCard].sort((a, b) =>
          a.room_number.localeCompare(b.room_number, undefined, {
            numeric: true,
            sensitivity: "base",
          })
        )
      );
      setAddingRoom((current) => ({ ...current, [group]: false }));
      setNewRoomDrafts((current) => ({ ...current, [group]: undefined }));
      setMessage(
        tr(
          `Added ${data.room.room_number}. It is now available in room selection.`,
          `${data.room.room_number} जोडली. ती आता खोली निवडीत उपलब्ध आहे.`
        )
      );
    } catch (saveError) {
      setError(
        saveError instanceof Error ? saveError.message : "Unable to add this room."
      );
    } finally {
      setSavingKey(null);
    }
  };

  const removeRoom = async (group: ManagedRoomGroup, roomId: string) => {
    const room = rooms.find((item) => item.id === roomId);
    if (!room) return;
    if (
      !window.confirm(
        tr(
          `Remove ${room.room_number} from room selection? Its booking history will be kept.`,
          `${room.room_number} खोली निवडीतून काढायची? तिचा बुकिंग इतिहास जतन राहील.`
        )
      )
    ) {
      return;
    }

    const key = `remove-room:${group}`;
    setSavingKey(key);
    setMessage("");
    setError("");
    try {
      const response = await apiFetch(
        `http://localhost:5000/api/rooms/${roomId}`,
        { method: "DELETE" }
      );
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.message || "Unable to remove this room.");
      }
      setRooms((current) => current.filter((item) => item.id !== roomId));
      setRemoveRoomIds((current) => ({ ...current, [group]: "" }));
      setRemovingRoom((current) => ({ ...current, [group]: false }));
      setMessage(
        tr(
          `${room.room_number} was removed from room selection. Its history is preserved.`,
          `${room.room_number} खोली निवडीतून काढली. तिचा इतिहास जतन केला आहे.`
        )
      );
    } catch (removeError) {
      setError(
        removeError instanceof Error
          ? removeError.message
          : "Unable to remove this room."
      );
    } finally {
      setSavingKey(null);
    }
  };

  const saveRoom = async (room: RoomRateCard) => {
    const key = `room:${room.id}`;
    setSavingKey(key);
    setMessage("");
    setError("");
    try {
      const response = await apiFetch(
        `http://localhost:5000/api/rooms/${room.id}/rate-card`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            room_capacity: room.room_capacity,
            bed_capacity: room.bed_capacity,
            esm_room_rate: room.esm_room_rate,
            serving_room_rate: room.serving_room_rate,
            civilian_room_rate: room.civilian_room_rate,
          }),
        }
      );
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.message || "Unable to save this room's settings.");
      }
      setRooms((current) =>
        current.map((currentRoom) =>
          currentRoom.id === room.id
            ? {
                ...currentRoom,
                room_capacity: data.rateCard.room_capacity,
                bed_capacity: data.rateCard.bed_capacity,
                esm_room_rate: data.rateCard.esm_room_rate,
                serving_room_rate: data.rateCard.serving_room_rate,
                civilian_room_rate: data.rateCard.civilian_room_rate,
              }
            : currentRoom
        )
      );
      setMessage(
        tr(
          `Saved settings for ${room.room_number}.`,
          `${room.room_number} साठी सेटिंग्ज जतन केल्या.`
        )
      );
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : "Unable to save room settings."
      );
    } finally {
      setSavingKey(null);
    }
  };

  const saveDelayedCheckoutRates = async () => {
    const draft = delayedCheckoutRates;
    const gracePeriodMinutes = Number(delayedCheckoutGraceMinutes);
    if (
      !Number.isSafeInteger(gracePeriodMinutes) ||
      gracePeriodMinutes < 0 ||
      gracePeriodMinutes > 1440 ||
      delayedCheckoutRateCategories.some(({ key }) =>
        !draft[key].trim() ||
        !Number.isFinite(Number(draft[key])) ||
        Number(draft[key]) < 0
      )
    ) {
      setError(
        tr(
          "Enter a grace period from 0 to 1440 minutes and a valid non-negative rate for every category.",
          "प्रत्येक प्रकारासाठी शून्य किंवा त्यापेक्षा जास्त योग्य दर भरा."
        )
      );
      return;
    }

    const key = "delayed-checkout-rates";
    setSavingKey(key);
    setError("");
    setMessage("");
    try {
      const response = await apiFetch(
        "http://localhost:5000/api/rooms/delayed-checkout-rates",
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            gracePeriodMinutes,
            rates: Object.fromEntries(
              delayedCheckoutRateCategories.map(({ key: category }) => [
                category,
                Number(draft[category]),
              ])
            ),
          }),
        }
      );
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(
          data.message || "Unable to save delayed check-out rates."
        );
      }
      setMessage(
        tr(
          "Saved shared delayed check-out rates.",
          "सामायिक उशिरा चेक-आउटचे दर जतन केले."
        )
      );
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : "Unable to save delayed check-out rates."
      );
    } finally {
      setSavingKey(null);
    }
  };

  const getIdentityDraft = (room: RoomRateCard) => {
    const normalizedCategory = room.category_name
      .trim()
      .toUpperCase()
      .replace(/[\s-]+/g, "_");
    const category: RoomIdentityCategory =
      normalizedCategory === "AC"
        ? "AC"
        : normalizedCategory === "NAC" || normalizedCategory === "NON_AC"
          ? "NAC"
          : normalizedCategory === "DM" || normalizedCategory.includes("DORMITORY")
            ? "DM"
            : normalizedCategory === "HALL"
              ? "HALL"
              : normalizedCategory.includes("VIP")
                ? "VIP"
                : "OTHER";

    return identityDrafts[room.id] ?? {
      room_number: room.room_number,
      category,
    };
  };

  const updateRoomIdentity = (
    room: RoomRateCard,
    field: "room_number" | "category",
    value: string
  ) => {
    const currentDraft = getIdentityDraft(room);
    setIdentityDrafts((current) => ({
      ...current,
      [room.id]: {
        ...currentDraft,
        [field]: value,
      },
    }));
    setMessage("");
  };

  const saveRoomIdentity = async (room: RoomRateCard) => {
    const identity = getIdentityDraft(room);
    if (!isValidRoomNumber(identity.room_number)) {
      setMessage("");
      setError(
        tr(
          "Use 1 to 20 letters, numbers, spaces, periods, hyphens or underscores for the room number.",
          "खोली क्रमांकासाठी 1 ते 20 अक्षरे, अंक, रिकामी जागा, डॉट, हायफन किंवा अंडरस्कोर वापरा."
        )
      );
      return;
    }

    const key = `identity:${room.id}`;
    setSavingKey(key);
    setMessage("");
    setError("");
    try {
      const response = await apiFetch(
        `http://localhost:5000/api/rooms/${room.id}/identity`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            room_number: identity.room_number,
            category: roomIdentityApiCategory[identity.category],
          }),
        }
      );
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.message || "Unable to update this room.");
      }
      const savedRoom = {
        ...room,
        room_number: data.room.room_number,
        category_name: data.room.category_name,
        gender_restriction:
          data.room.gender_restriction ?? room.gender_restriction,
      };
      setRooms((current) =>
        current.map((currentRoom) =>
          currentRoom.id === room.id
            ? savedRoom
            : currentRoom
        )
      );
      const savedGroup = getRoomGroup(savedRoom);
      setOpenAccordion(
        savedGroup === "DM"
          ? "dm-room-identities"
          : `category-${savedGroup.toLowerCase()}`
      );
      setIdentityDrafts((current) => {
        const next = { ...current };
        delete next[room.id];
        return next;
      });
      setMessage(
        tr(
          `Updated ${data.room.room_number} room category and number.`,
          `${data.room.room_number} खोलीचा प्रकार आणि क्रमांक बदलला.`
        )
      );
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : "Unable to update room category or number."
      );
    } finally {
      setSavingKey(null);
    }
  };

  const renderRoomIdentityEditor = (room: RoomRateCard) => {
    const draft = getIdentityDraft(room);
    return (
      <div className="customize-room-identity">
        <strong className="customize-room-section-label">
          {tr("ROOM IDENTIFICATION", "खोलीची माहिती")}
        </strong>
        <label>
          <span>{tr("Room number", "खोली क्रमांक")}</span>
          <input
            aria-label={`${room.room_number} room number`}
            type="text"
            maxLength={20}
            value={draft.room_number}
            onChange={(event) =>
              updateRoomIdentity(room, "room_number", event.target.value)
            }
          />
        </label>
        <label>
          <span>{tr("Room category", "खोलीचा प्रकार")}</span>
          <select
            aria-label={`${room.room_number} room category`}
            value={draft.category}
            onChange={(event) =>
              updateRoomIdentity(
                room,
                "category",
                event.target.value as RoomIdentityCategory
              )
            }
          >
            {roomIdentityCategoryOptions.map((option) => (
              <option
                key={option.value}
                value={option.value}
                disabled={
                  option.value === "OTHER" &&
                  room.is_bookable &&
                  draft.category !== "OTHER"
                }
              >
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="customize-room-identity-save"
          onClick={() => void saveRoomIdentity(room)}
          disabled={savingKey !== null}
        >
          {savingKey === `identity:${room.id}`
            ? tr("Saving…", "जतन होत आहे...")
            : tr("Save room identification", "प्रकार / क्रमांक जतन करा")}
        </button>
        {getRoomGroup(room) === "DM" && (
          <div className="customize-room-gender-restriction">
            <label>
              <span>{tr("Gender restriction", "लिंग मर्यादा")}</span>
              <select
                aria-label={`${room.room_number} gender restriction`}
                value={room.gender_restriction}
                onChange={(event) =>
                  setRooms((current) =>
                    current.map((currentRoom) =>
                      currentRoom.id === room.id
                        ? {
                            ...currentRoom,
                            gender_restriction:
                              event.target.value as GenderRestriction,
                          }
                        : currentRoom
                    )
                  )
                }
              >
                <option value="ANY">{tr("Any gender", "सर्व लिंग")}</option>
                <option value="MALE">{tr("Male only", "फक्त पुरुष")}</option>
                <option value="FEMALE">{tr("Female only", "फक्त महिला")}</option>
              </select>
            </label>
            <button
              type="button"
              onClick={() => void saveGenderRestriction(room)}
              disabled={savingKey !== null}
            >
              {savingKey === `gender:${room.id}`
                ? tr("Saving…", "जतन होत आहे...")
                : tr("Save restriction", "मर्यादा जतन करा")}
            </button>
          </div>
        )}
      </div>
    );
  };

  const saveGenderRestriction = async (room: RoomRateCard) => {
    const key = `gender:${room.id}`;
    setSavingKey(key);
    setMessage("");
    setError("");
    try {
      const response = await apiFetch(
        `http://localhost:5000/api/rooms/${room.id}/gender-restriction`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            gender_restriction: room.gender_restriction,
          }),
        }
      );
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(
          data.message || "Unable to update the room gender restriction."
        );
      }
      setRooms((current) =>
        current.map((currentRoom) =>
          currentRoom.id === room.id
            ? {
                ...currentRoom,
                gender_restriction: data.room.gender_restriction,
              }
            : currentRoom
        )
      );
      setMessage(
        tr(
          `Saved gender restriction for ${room.room_number}.`,
          `${room.room_number} साठी लिंग मर्यादा जतन केली.`
        )
      );
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : "Unable to update the room gender restriction."
      );
    } finally {
      setSavingKey(null);
    }
  };

  const toggleMaintenance = async (room: RoomRateCard) => {
    const nextState = !room.is_under_maintenance;
    const key = `maintenance:${room.id}`;
    setSavingKey(key);
    setMessage("");
    setError("");

    try {
      const response = await apiFetch(
        `http://localhost:5000/api/rooms/${room.id}/maintenance`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ is_under_maintenance: nextState }),
        }
      );
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.message || "Unable to update maintenance status.");
      }

      setRooms((current) =>
        current.map((currentRoom) =>
          currentRoom.id === room.id
            ? { ...currentRoom, is_under_maintenance: nextState }
            : currentRoom
        )
      );
      setMessage(
        nextState
          ? tr(
              `${room.room_number} is unavailable for maintenance.`,
              `${room.room_number} देखभालीसाठी अनुपलब्ध केली आहे.`
            )
          : tr(
              `${room.room_number} is available for booking again.`,
              `${room.room_number} पुन्हा बुकिंगसाठी उपलब्ध आहे.`
            )
      );
    } catch (maintenanceError) {
      setError(
        maintenanceError instanceof Error
          ? maintenanceError.message
          : "Unable to update maintenance status."
      );
    } finally {
      setSavingKey(null);
    }
  };

  const renderMaintenanceControl = (room: RoomRateCard) => (
    <div className="customize-rate-availability">
      <strong className="customize-rate-availability-heading">
        {tr("ROOM AVAILABILITY", "खोलीची उपलब्धता")}
      </strong>
      <div className="customize-rate-card-footer">
        <span>
          {room.is_under_maintenance
            ? tr("Under maintenance", "देखभाल सुरू")
            : room.is_bookable
              ? tr("Available for booking", "बुकिंगसाठी उपलब्ध")
              : tr("Not bookable", "बुकिंगसाठी नाही")}
        </span>
        <button
          type="button"
          className={room.is_under_maintenance ? "secondary-action" : undefined}
          onClick={() => void toggleMaintenance(room)}
          disabled={savingKey !== null}
        >
          {savingKey === `maintenance:${room.id}`
            ? tr("Saving…", "जतन होत आहे...")
            : room.is_under_maintenance
              ? tr("End maintenance", "देखभाल पूर्ण")
              : tr("Mark maintenance", "देखभाल सुरू करा")}
        </button>
      </div>
    </div>
  );
  const renderRoomInventoryBadges = (room: RoomRateCard) => (
    <div className="customize-room-inventory-badges">
      {room.room_note && <span>{room.room_note}</span>}
      {!room.is_bookable && (
        <span>{tr("Not bookable", "बुकिंगसाठी नाही")}</span>
      )}
      {room.gender_restriction === "MALE" && (
        <span>{tr("Male guests only", "फक्त पुरुष")}</span>
      )}
      {room.gender_restriction === "FEMALE" && (
        <span>{tr("Female guests only", "फक्त महिला")}</span>
      )}
    </div>
  );

  const saveDmRates = async () => {
    setSavingKey("dm-rates");
    setMessage("");
    setError("");
    try {
      const response = await apiFetch(
        "http://localhost:5000/api/rooms/rate-card/category/dormitory",
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(dmRates),
        }
      );
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.message || "Unable to save shared DM rates.");
      }
      setRooms((current) =>
        current.map((room) =>
          getRoomGroup(room) === "DM" && room.is_bookable
            ? {
                ...room,
                esm_room_rate:
                  dmRates.esm_room_rate || null,
                serving_room_rate:
                  dmRates.serving_room_rate || null,
                civilian_room_rate: dmRates.civilian_room_rate || null,
              }
            : room
        )
      );
      setDmRatesDiffer(false);
      setMessage(
        tr(
          `Shared rates saved for ${data.updatedRooms} DM rooms.`,
          `${data.updatedRooms} DM खोल्यांसाठी समान दर जतन केले.`
        )
      );
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : "Unable to save shared DM rates."
      );
    } finally {
      setSavingKey(null);
    }
  };

  const renderRoomFields = (room: RoomRateCard) => (
    <div className="customize-rate-fields">
      <strong className="customize-rate-settings-heading">{tr("ROOM SETTINGS", "खोलीची सेटिंग")}</strong>

      {fields.map((field) => (
        <label className="customize-rate-field" key={field.key}>
          <span>{tr(field.label, field.label)}</span>
          <span className="customize-rate-input-wrap">
            {field.key.endsWith("_rate") && <span>₹</span>}
            <input
              aria-label={`${room.room_number} ${field.label}`}
              type="number"
              min={field.min}
              step={field.step}
              value={room[field.key] ?? ""}
              onChange={(event) =>
                updateRoom(room.id, field.key, event.target.value)
              }
            />
          </span>
        </label>
      ))}
    </div>
  );

  const renderNewRoomCard = (group: ManagedRoomGroup) => {
    const draft = newRoomDrafts[group];
    if (!addingRoom[group] || !draft) return null;

    return (
      <article className="customize-rate-card" key={`new-room:${group}`}>
        <div className="customize-rate-card-heading">
          <div className="customize-rate-room-mark" aria-hidden="true">{group}</div>
          <div>
            <span>{tr("NEW ROOM", "NEW ROOM")}</span>
            <h3>{tr("Room configuration", "Room configuration")}</h3>
          </div>
          <div className="customize-rate-bed-summary">
            <strong>{draft.bed_capacity || "0"}</strong>
            <span>{tr("physical beds", "physical beds")}</span>
          </div>
        </div>
        <div className="customize-room-identity">
          <label>
            <span>{tr("Room number", "Room number")}</span>
            <input
              aria-label={`${group} room number`}
              type="text"
              maxLength={20}
              value={draft.room_number}
              onChange={(event) =>
                updateNewRoomDraft(group, "room_number", event.target.value)
              }
            />
          </label>
          <label>
            <span>{tr("Room category", "Room category")}</span>
            <select value={group} disabled aria-label={`${group} room category`}>
              <option value={group}>{group}</option>
            </select>
          </label>
          <label className="customize-new-room-availability">
            <span>{tr("Room availability / maintenance", "Room availability / maintenance")}</span>
            <select
              value={draft.availability}
              onChange={(event) =>
                updateNewRoomDraft(
                  group,
                  "availability",
                  event.target.value as NewRoomDraft["availability"]
                )
              }
            >
              <option value="AVAILABLE">{tr("Available for booking", "Available for booking")}</option>
              <option value="NOT_BOOKABLE">{tr("Not bookable", "Not bookable")}</option>
              <option value="MAINTENANCE">{tr("Under maintenance", "Under maintenance")}</option>
            </select>
          </label>
        </div>
        <div className="customize-rate-fields">
          <strong className="customize-rate-settings-heading">
            {tr("ROOM SETTINGS", "ROOM SETTINGS")}
          </strong>
          {fields.map((field) => (
            <label className="customize-rate-field" key={field.key}>
              <span>{tr(field.label, field.label)}</span>
              <span className="customize-rate-input-wrap">
                {field.key.endsWith("_rate") && <span>₹</span>}
                <input
                  aria-label={`${group} ${field.label}`}
                  type="number"
                  min={field.min}
                  step={field.step}
                  value={draft[field.key]}
                  onChange={(event) =>
                    updateNewRoomDraft(group, field.key, event.target.value)
                  }
                />
              </span>
            </label>
          ))}
        </div>
        <div className="customize-rate-card-footer">
          <button
            type="button"
            className="customize-new-room-cancel"
            onClick={() => {
              setAddingRoom((current) => ({ ...current, [group]: false }));
              setNewRoomDrafts((current) => ({ ...current, [group]: undefined }));
            }}
            disabled={savingKey !== null}
          >
            {tr("Cancel", "Cancel")}
          </button>
          <button
            type="button"
            onClick={() => void saveNewRoom(group)}
            disabled={savingKey !== null}
          >
            {savingKey === `create-room:${group}`
              ? tr("Saving…", "Saving…")
              : tr("Save", "Save")}
          </button>
        </div>
      </article>
    );
  };

  return (
    <main className="customize-rates-screen">
      <header className="customize-rates-header">
        <button
          type="button"
          className="customize-rates-back"
          onClick={onBack}
        >
          ← {tr("Dashboard", "डॅशबोर्ड")}
        </button>
        <div className="customize-rates-title-row">
          <div className="customize-rates-mark" aria-hidden="true">₹</div>
          <div>
            <span className="customize-rates-eyebrow">
              {tr("ADMINISTRATION", "प्रशासन")}
            </span>
            <h1>{tr("Customize Room and Rates", "खोली आणि दर सानुकूलित करा")}</h1>
            <p>
              {tr(
                "Manage approved rates and capacities. Beds are for availability tracking only and never have a separate charge.",
                "मंजूर दर आणि क्षमता व्यवस्थापित करा. बेड फक्त उपलब्धता तपासण्यासाठी आहेत; त्यांचे वेगळे शुल्क नाही."
              )}
            </p>
          </div>
        </div>
      </header>

      <section className="customize-rates-content">
        <div className="customize-rates-notice">
          <span aria-hidden="true">i</span>
          <p>
            {tr(
              "Only enter department-approved rates. Blank rates remain unconfigured and cannot be used for pricing.",
              "विभागाने मंजूर केलेले दरच प्रविष्ट करा. रिकामे दर किंमत ठरवण्यासाठी वापरता येणार नाहीत."
            )}
          </p>
        </div>

        {error && <p className="customize-rates-error" role="alert">{error}</p>}
        {message && <p className="customize-rates-success" role="status">{message}</p>}

        {loading ? (
          <div className="customize-rates-empty">
            {tr("Loading room rate cards…", "खोलीचे दर कार्ड लोड होत आहेत...")}
          </div>
        ) : (
          <div className="customize-rate-sections">
          <Accordion
            id="delayed-checkout"
            title={tr("Delayed Check-Out Fine Rates", "उशिरा चेक-आउट दंडाचे दर")}
            expanded={openAccordion === "delayed-checkout"}
            onToggle={() => toggleAccordion("delayed-checkout")}
          >
          <section className="customize-rate-category">
            <header className="customize-rate-category-heading">
              <div>
                <span>{tr("ADMIN CONFIGURATION", "प्रशासकीय सेटिंग")}</span>
                <h2>{tr("Delayed Check-Out Fine Rates", "उशिरा चेक-आउट दंडाचे दर")}</h2>
              </div>
              <small>{tr("One shared rate for each category · per started hour", "प्रत्येक प्रकारासाठी एक सामायिक दर · सुरू झालेल्या प्रत्येक तासासाठी")}</small>
            </header>
            <p className="customize-rates-notice">
              {tr(
                "No fine during the configured grace period after each booking's expected checkout time. After that, every started hour is charged at the configured rate.",
                "अपेक्षित चेक-आउट वेळेनंतरच्या grace periodमध्ये दंड नाही. त्यानंतर सुरू झालेला प्रत्येक तास ठरवलेल्या दराने आकारला जाईल."
              )}
            </p>
            <div className="customize-rate-fields">
              <label className="customize-rate-field">
                <span>Shared grace period after expected checkout (minutes)</span>
                <input
                  aria-label="Shared delayed checkout grace period in minutes"
                  type="number"
                  min="0"
                  max="1440"
                  step="1"
                  value={delayedCheckoutGraceMinutes}
                  onChange={(event) => setDelayedCheckoutGraceMinutes(event.target.value)}
                />
              </label>
            </div>
            <div className="customize-rate-grid">
              {delayedCheckoutRateCategories.map((category) => (
                  <article className="customize-rate-card" key={category.key}>
                    <div className="customize-rate-card-heading">
                      <div className="customize-rate-room-mark" aria-hidden="true">
                        {category.title}
                      </div>
                      <div>
                        <span>{tr("SHARED DELAYED CHECK-OUT RATE", "सामायिक उशिरा चेक-आउट दर")}</span>
                        <h3>{isMarathi ? category.titleMr : category.title}</h3>
                      </div>
                    </div>
                    <div className="customize-rate-fields">
                      <label className="customize-rate-field">
                        <span>{tr("Fine per started hour (₹)", "सुरू झालेल्या प्रत्येक तासाचा दंड (₹)")}</span>
                        <span className="customize-rate-input-wrap">
                          <span>₹</span>
                          <input
                            aria-label={`${category.title} shared delayed checkout hourly rate`}
                            type="number"
                            min="0"
                            step="0.01"
                            value={delayedCheckoutRates[category.key]}
                            onChange={(event) =>
                              setDelayedCheckoutRates((current) => ({
                                ...current,
                                [category.key]: event.target.value,
                              }))
                            }
                          />
                        </span>
                      </label>
                    </div>
                    <div className="customize-rate-card-footer">
                      <span>
                        {tr(category.appliesTo, category.appliesToMr)}
                        {" · "}
                        {tr(
                          `${delayedCheckoutGraceMinutes}-minute grace period`,
                          `${delayedCheckoutGraceMinutes} मिनिटांचा grace period`
                        )}
                      </span>
                    </div>
                  </article>
                ))}
            </div>
            <div className="customize-rate-card-footer">
              <span>
                {tr(
                  "Each category rate applies to every room listed on its card. DM and Hall beds are not charged a late-checkout fine.",
                  "प्रत्येक प्रकारचा दर त्या कार्डवर नमूद केलेल्या सर्व खोल्यांना लागू होतो. DM आणि Hall बेडसाठी उशिरा चेक-आउट दंड आकारला जात नाही."
                )}
              </span>
              <button
                type="button"
                onClick={() => void saveDelayedCheckoutRates()}
                disabled={savingKey !== null}
              >
                {savingKey === "delayed-checkout-rates"
                  ? tr("Saving…", "जतन होत आहे...")
                  : tr("Save shared fine rates", "सामायिक दंडाचे दर जतन करा")}
              </button>
            </div>
          </section>
          </Accordion>
            {groupedRooms.flatMap(({ group, rooms: groupRooms }) => [
              <Accordion
                key={`category:${group}`}
                id={`category-${group.toLowerCase()}`}
                title={`${tr("ROOM CATEGORY", "खोलीचा प्रकार")} – ${group}`}
                summary={
                  group === "DM"
                    ? tr(`${groupRooms.length} rooms · shared rates`, `${groupRooms.length} खोल्या · समान दर`)
                    : tr(`${groupRooms.length} rooms`, `${groupRooms.length} खोल्या`)
                }
                expanded={openAccordion === `category-${group.toLowerCase()}`}
                onToggle={() => toggleAccordion(`category-${group.toLowerCase()}`)}
              >
              <section className={`customize-rate-category category-${group.toLowerCase()}`}>
                <header className="customize-rate-category-heading">
                  <div>
                    <span>{tr("ROOM CATEGORY", "खोलीचा प्रकार")}</span>
                    <h2>{group}</h2>
                  </div>
                  <small>
                    {group === "DM"
                      ? tr(`${groupRooms.length} rooms · shared rates`, `${groupRooms.length} खोल्या · समान दर`)
                      : tr(`${groupRooms.length} rooms`, `${groupRooms.length} खोल्या`)}
                  </small>
                </header>

                {(group === "AC" || group === "NAC") && (
                  <>
                    <div className="customize-room-management-actions">
                      <button
                        type="button"
                        onClick={() => openRoomDraft(group)}
                        disabled={savingKey !== null}
                      >
                        + {tr("Add Room", "Add Room")}
                      </button>
                      <button
                        type="button"
                        className="customize-remove-room-trigger"
                        onClick={() =>
                          setRemovingRoom((current) => ({
                            ...current,
                            [group]: !current[group],
                          }))
                        }
                        disabled={savingKey !== null || groupRooms.length === 0}
                      >
                        − {tr("Remove Room", "Remove Room")}
                      </button>
                    </div>
                    {removingRoom[group] && (
                      <div className="customize-room-remove-panel">
                        <label>
                          <span>{tr("Select a room to remove", "Select a room to remove")}</span>
                          <select
                            value={removeRoomIds[group]}
                            onChange={(event) =>
                              setRemoveRoomIds((current) => ({
                                ...current,
                                [group]: event.target.value,
                              }))
                            }
                          >
                            <option value="">{tr("Select room", "Select room")}</option>
                            {groupRooms.map((room) => (
                              <option key={room.id} value={room.id}>
                                {room.room_number}
                              </option>
                            ))}
                          </select>
                        </label>
                        <button
                          type="button"
                          className="customize-remove-room-confirm"
                          onClick={() => void removeRoom(group, removeRoomIds[group])}
                          disabled={savingKey !== null || !removeRoomIds[group]}
                        >
                          {savingKey === `remove-room:${group}`
                            ? tr("Removing…", "Removing…")
                            : tr("Remove selected room", "Remove selected room")}
                        </button>
                      </div>
                    )}
                  </>
                )}

                {group === "DM" ? (
                  <>
                    <div className="customize-rate-grid">
                      <article className="customize-rate-card customize-rate-shared-card">
                        <div className="customize-rate-card-heading">
                          <div className="customize-rate-room-mark" aria-hidden="true">DM</div>
                          <div>
                            <span>{tr("ONE RATE SET FOR EVERY DM", "सर्व DM साठी एकच दर")}</span>
                            <h3>{tr("Shared DM rates", "सामायिक DM दर")}</h3>
                          </div>
                        </div>
                        <div className="customize-rate-fields">
                          {dmRateFields.map((field) => (
                              <label className="customize-rate-field" key={field.key}>
                                <span>{tr(field.label, field.label)}</span>
                                <span className="customize-rate-input-wrap">
                                  <span>₹</span>
                                  <input
                                    aria-label={`Shared DM ${field.label}`}
                                    type="number"
                                    min={field.min}
                                    step={field.step}
                                    value={dmRates[field.key]}
                                    onChange={(event) => {
                                      setDmRates((current) => ({
                                        ...current,
                                        [field.key]: event.target.value,
                                      }));
                                      setMessage("");
                                    }}
                                  />
                                </span>
                              </label>
                            ))}
                        </div>
                        {dmRatesDiffer && (
                          <p className="customize-rate-warning">
                            {tr(
                              "Existing DM rates differ. Saving these values will standardize all DM rooms.",
                              "सध्याचे DM दर वेगवेगळे आहेत. जतन केल्यावर सर्व बुकिंगसाठी उपलब्ध DM खोल्यांचे दर समान होतील."
                            )}
                          </p>
                        )}
                        <div className="customize-rate-card-footer">
                          <span>{tr("Applies to every bookable DM room.", "बुकिंगसाठी उपलब्ध प्रत्येक DM खोलीला लागू.")}</span>
                          <button
                            type="button"
                            onClick={() => void saveDmRates()}
                            disabled={savingKey !== null}
                          >
                            {savingKey === "dm-rates"
                              ? tr("Saving…", "जतन होत आहे...")
                              : tr("Save DM rates", "DM दर जतन करा")}
                          </button>
                        </div>
                      </article>
                    </div>
                  </>
                ) : (
                  <div className="customize-rate-grid">
                    {(group === "AC" || group === "NAC") && renderNewRoomCard(group)}
                    {groupRooms.map((room) => (
                      <article className="customize-rate-card" key={room.id}>
                        <div className="customize-rate-card-heading">
                          <div className="customize-rate-room-mark" aria-hidden="true">
                            {group}
                          </div>
                          <div>
                            <span>{room.category_name}</span>
                            <h3>{room.room_number}</h3>
                            {renderRoomInventoryBadges(room)}
                          </div>
                          <div className="customize-rate-bed-summary">
                            <strong>{room.total_beds}</strong>
                            <span>{tr("physical beds", "उपलब्ध बेड")}</span>
                          </div>
                        </div>
                        {renderRoomIdentityEditor(room)}
                        {renderMaintenanceControl(room)}
                        {renderRoomFields(room)}
                        <div className="customize-rate-card-footer">
                          <span>
                            {room.esm_room_rate == null &&
                            room.serving_room_rate == null &&
                            room.civilian_room_rate == null
                              ? tr("Rates not configured", "दर कॉन्फिगर केलेले नाहीत")
                              : tr("Room settings", "खोलीची सेटिंग्ज")}
                          </span>
                          <button
                            type="button"
                            onClick={() => void saveRoom(room)}
                            disabled={savingKey !== null}
                          >
                            {savingKey === `room:${room.id}`
                              ? tr("Saving…", "जतन होत आहे...")
                              : tr("Save", "जतन करा")}
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </section>
              </Accordion>,
              ...(group === "DM" ? [<Accordion
                key="dm-room-identities"
                id="dm-room-identities"
                title={tr("DM Room Names and Categories", "DM खोलीचे नाव आणि प्रकार")}
                summary={tr(
                  `${groupRooms.length} rooms`,
                  `${groupRooms.length} खोल्या`
                )}
                expanded={openAccordion === "dm-room-identities"}
                onToggle={() => toggleAccordion("dm-room-identities")}
              >
                <section className="customize-room-identity-list">
                  <p>
                    {tr(
                      "Change the room number and category when the room has no active or future usage.",
                      "सक्रिय किंवा भविष्यातील वापर नसताना खोलीचा क्रमांक आणि प्रकार बदला."
                    )}
                  </p>
                  <div className="customize-rate-grid">
                    {groupRooms.map((room) => (
                        <article className="customize-rate-card" key={`identity:${room.id}`}>
                          <div className="customize-rate-card-heading">
                            <div className="customize-rate-room-mark" aria-hidden="true">DM</div>
                            <div>
                              <span>{room.category_name}</span>
                              <h3>{room.room_number}</h3>
                              {renderRoomInventoryBadges(room)}
                            </div>
                          </div>
                          {renderRoomIdentityEditor(room)}
                          {renderMaintenanceControl(room)}
                          <div className="customize-rate-fields">
                            <strong className="customize-rate-settings-heading">
                              {tr("ROOM SETTINGS", "खोलीची सेटिंग")}
                            </strong>
                            {fields
                              .filter((field) => field.key.endsWith("_capacity"))
                              .map((field) => (
                                <label className="customize-rate-field" key={field.key}>
                                  <span>{tr(field.label, field.label)}</span>
                                  <span className="customize-rate-input-wrap">
                                    <input
                                      aria-label={`${room.room_number} ${field.label}`}
                                      type="number"
                                      min={field.min}
                                      step={field.step}
                                      value={room[field.key] ?? ""}
                                      onChange={(event) =>
                                        updateRoom(room.id, field.key, event.target.value)
                                      }
                                    />
                                  </span>
                                </label>
                              ))}
                          </div>
                          <div className="customize-rate-card-footer">
                            <span>{tr("Capacity only", "फक्त क्षमता")}</span>
                            <button
                              type="button"
                              onClick={() => void saveRoom(room)}
                              disabled={savingKey !== null}
                            >
                              {savingKey === `room:${room.id}`
                                ? tr("Saving…", "जतन होत आहे...")
                                : tr("Save capacity", "क्षमता जतन करा")}
                            </button>
                          </div>
                        </article>
                      ))}
                  </div>
                </section>
              </Accordion>] : []),
            ])}
          </div>
        )}
      </section>
    </main>
  );
}

export default CustomizeRates;
