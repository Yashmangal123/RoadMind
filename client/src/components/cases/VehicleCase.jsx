import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { Crosshair, LocateFixed, Route as RouteIcon } from 'lucide-react';
import { KindIcon, KIND_LABEL } from '../icons.jsx';
import { StatusPill, Pill, RiskChip, Empty } from '../ui.jsx';
import { risk as riskMap, useStore, vehicles } from '../../lib/store.js';
import { ui, useUI } from '../../lib/ui.js';
import { selectObject } from '../../lib/select.js';
import { fmtTime } from '../../lib/format.js';

export const vehicleTitle = (id) => id;

export default function VehicleCase({ id, city }) {
  useStore((v) => v.vehicleTick); useStore((v) => v.riskTick);
  const alerts = useStore((v) => v.alerts).filter((a) => a.vehicleId === id).slice(0, 6);
  const following = useUI((s) => s.followId === id);
  const v = vehicles.get(id);
  if (!v) return <Empty>Vehicle {id} is not in the live fleet snapshot.</Empty>;
  const edge = v.edgeId ? city?.edgeIdx?.get(v.edgeId) : null; const rk = v.edgeId ? riskMap.get(v.edgeId) : null;
  const sensors = [['Engine temp', v.temp, '°C'], ['Vibration', v.vib, 'g'], ['Fuel', v.fuel, '%']].filter(([, x]) => x != null);
  return (
    <>
      <div className="row"><Pill color="var(--info)"><KindIcon kind={v.kind} size={12} /> {KIND_LABEL[v.kind] || v.kind}</Pill><StatusPill s={v.status} /><span className="spacer" /><span className="small faint">fleet {v.fleetId || '—'}</span></div>
      <div className="stat">
        <div><div className="l">Speed</div><div className="v">{Math.round(v.speed || 0)}<small className="faint"> km/h</small></div></div>
        <div><div className="l">Heading</div><div className="v">{Math.round(v.heading || 0)}°</div></div>
        <div><div className="l">Seq</div><div className="v">{v.seq ?? '—'}</div></div>
      </div>
      <div className="actions">
        <button type="button" className="btn sm" onClick={() => selectObject('vehicle', id, { city })}><Crosshair size={13} aria-hidden="true" />Locate</button>
        <button type="button" className={`btn sm ${following ? 'on' : ''}`} aria-pressed={following} onClick={() => ui.follow(following ? null : id)}><LocateFixed size={13} aria-hidden="true" />{following ? 'Following' : 'Follow'}</button>
        <Link className="btn sm" to={`/vehicles?id=${encodeURIComponent(id)}`}><RouteIcon size={13} aria-hidden="true" />Digital twin</Link>
      </div>
      {sensors.length > 0 && <section className="sec"><h3>Sensors</h3><dl className="kv">{sensors.map(([l, x, u]) => <Fragment key={l}><dt>{l}</dt><dd>{Number(x).toFixed(l === 'Vibration' ? 2 : 0)} {u}</dd></Fragment>)}</dl></section>}
      {edge && <section className="sec"><h3>Current road</h3>
        <div className="row"><b>{edge.name}</b><span className="small faint">limit {edge.limit} km/h</span><span className="spacer" />{rk && <RiskChip risk={rk[1]} />}</div>
        <button type="button" className="btn sm" style={{ justifySelf: 'start' }} onClick={() => selectObject('road', v.edgeId, { city })}>Inspect road risk</button></section>}
      <section className="sec"><h3>Alerts</h3>
        {alerts.length ? alerts.map((a, i) => <div key={i} className="small"><Pill color={a.severity === 'critical' ? 'var(--red)' : 'var(--amber)'}>{a.severity}</Pill> {a.message || a.label || a.kind} <span className="faint">{fmtTime(a.at)}</span></div>) : <span className="small faint">No active alerts for this vehicle.</span>}
      </section>
    </>
  );
}
