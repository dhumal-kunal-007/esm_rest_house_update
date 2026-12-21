import type { DirectBookingDetails, Guest } from "../pages/Booking";
import BrandLogo from "./BrandLogo";
import "./BookingApplicationPrint.css";

type Category = DirectBookingDetails["guestType"];
type PrintedGuest = Pick<Guest, "name" | "age" | "gender" | "actualGender" | "relationship" | "mobile">;

interface ApplicationProps {
  bookingType: string;
  applicationDate: string;
  bookingReference?: string;
  applicant: {
    name: string;
    rank: string;
    serviceNumber: string;
    applicantType: string;
    mobile: string;
    email: string;
    address: string;
  };
  room: string;
  checkIn: string;
  checkOut: string;
  stayDays: number;
  childrenBelowTwelve: string;
  guestType: Category;
  occupants: (PrintedGuest & { rowKey: number })[];
  bedSelections?: { category: Category; room?: string; number?: number }[];
  paymentMethod: DirectBookingDetails["paymentMethod"];
  rate: number;
  total: number;
}

const categories = { ESM: "Ex-Serviceman", SERVING: "Serving", CIVILIAN: "Civilian" };
const paymentMethods = { CASH: "Cash", UPI: "UPI", CHEQUE: "Cheque", CREDIT_MEMO: "Credit Memo" };
const currency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const money = (value: number) => Number.isFinite(value) && value > 0 ? currency.format(value) : "—";
const readable = (value: string) => value ? value[0] + value.slice(1).toLowerCase() : "—";

function Field({ label, value }: { label: string; value: string }) {
  return <div><dt>{label}</dt><dd>{value.trim() || "—"}</dd></div>;
}

export default function BookingApplicationPrint({
  bookingType, applicationDate, bookingReference, applicant, room, checkIn, checkOut, stayDays,
  childrenBelowTwelve, guestType, occupants, bedSelections, paymentMethod, rate, total,
}: ApplicationProps) {
  const { name, rank, serviceNumber, applicantType, mobile, email, address } = applicant;
  return (
    <article className="receptionist-application-print">
      <header>
        <BrandLogo alt="ESM Rest House emblem" />
        <div>
          <div className="application-brand">ESM Rest House <span>·</span> Pune</div>
          <h1>Booking Application</h1>
        </div>
        <div className="application-date">
          <strong>{bookingType}</strong>
          {bookingReference && <><span>Booking reference</span>{bookingReference}</>}
          <span>Application date</span>
          {applicationDate}
        </div>
      </header>

      <section>
        <h2>Applicant details</h2>
        <dl className="application-applicant">
          <Field label="Full name" value={name} />
          <Field label="Rank" value={rank} />
          <Field label="Service / Registration No." value={serviceNumber} />
          <Field label="Applicant type" value={applicantType === "EX_SERVICEMAN" ? categories.ESM : readable(applicantType)} />
          <Field label="Mobile" value={mobile} />
          <Field label="Email" value={email} />
          <Field label="Address" value={address} />
        </dl>
      </section>

      <section>
        <h2>Stay details</h2>
        <dl className="application-stay">
          <Field label="Room" value={room} />
          <Field label="Expected Check-in" value={checkIn} />
          <Field label="Expected Check-out" value={checkOut} />
          <Field label="Stay days" value={Number.isFinite(stayDays) ? String(stayDays) : ""} />
        </dl>
      </section>

      <section className="application-guests">
        <h2>Occupant details</h2>
        <div className="application-counts">
          <span>Occupants <b>{occupants.length}</b></span>
          <span>Children below 12 <b>{childrenBelowTwelve || "—"}</b></span>
          {!bedSelections && <span>Occupancy category <b>{categories[guestType]}</b></span>}
        </div>
        <table>
          <thead>
            <tr>
              <th className="application-index">No.</th>
              <th>Full name</th>
              <th className="application-relation">Relationship</th>
              <th className="application-age">Age</th>
              <th className="application-gender">Gender</th>
              <th className="application-mobile">Mobile</th>
              {bedSelections && <><th className="application-category">Category</th><th className="application-bed">Room / Bed</th></>}
            </tr>
          </thead>
          <tbody>
            {occupants.map((guest, index) => {
              const gender = ["MALE", "FEMALE"].includes(guest.gender) ? guest.gender : guest.actualGender;
              const bed = bedSelections?.[index];
              return (
                <tr key={guest.rowKey}>
                  <td>{index + 1}</td>
                  <td>{guest.name.trim() || "—"}</td>
                  <td>{readable(guest.relationship)}</td>
                  <td>{guest.age === "" || guest.age == null ? "—" : guest.age}</td>
                  <td>{readable(gender)}</td>
                  <td>{guest.mobile || "—"}</td>
                  {bedSelections && <><td>{bed ? categories[bed.category] : "—"}</td><td>{[
                    bed?.room, bed?.number != null ? `Bed ${bed.number}` : undefined,
                  ].filter(Boolean).join(" · ") || "—"}</td></>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section className="application-summary">
        <h2>Estimated charges</h2>
        <dl>
          <Field label="Payment method" value={paymentMethods[paymentMethod]} />
          <Field label={bedSelections ? "Total bed rent per day" : "Room rent per day"} value={money(rate)} />
          <Field label="Total rent" value={money(total)} />
        </dl>
        <footer>
          <span>Applicant’s signature</span>
          <span>Receptionist’s signature</span>
        </footer>
      </section>
    </article>
  );
}
