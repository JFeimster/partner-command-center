import { createPartnerTrackingLink } from "@/lib/actions";

export function TrackingLinkForm({ initialCampaign, destinations }: { initialCampaign?: string; destinations: {destination_id:string;destination_name:string;link_type:string}[] }) {
  if (!destinations.length) return <p>No approved destinations are available yet.</p>;
  return <form action={createPartnerTrackingLink} className="portal-form">
    <label>Destination<select className="portal-field" name="destination_id" required defaultValue=""><option value="" disabled>Select a destination</option>{destinations.map(d=><option key={d.destination_id} value={d.destination_id}>{d.destination_name} — {d.link_type === "customer_facing_funding" ? "Funding" : "Resource"}</option>)}</select></label>
    <label>Campaign label<input className="portal-field" name="campaign" maxLength={80} defaultValue={initialCampaign}/></label>
    <label>Channel<select className="portal-field" name="channel" defaultValue="email"><option value="email">Email</option><option value="social">Social</option><option value="website">Website</option><option value="other">Other</option></select></label>
    <button className="button button--yellow" type="submit">Create attributed link</button>
  </form>;
}
