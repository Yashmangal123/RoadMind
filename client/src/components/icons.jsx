import { Ambulance, Bus, Car, Flame, Package, ShieldHalf, Truck, Wrench } from 'lucide-react';

const BY_KIND = { PERSONAL: Car, COMMERCIAL: Truck, DELIVERY: Package, BUS: Bus, AMBULANCE: Ambulance, FIRE_ENGINE: Flame, POLICE: ShieldHalf, RECOVERY: Wrench };
export const KIND_LABEL = { PERSONAL: 'Personal car', COMMERCIAL: 'Commercial', DELIVERY: 'Delivery', BUS: 'Bus', AMBULANCE: 'Ambulance', FIRE_ENGINE: 'Fire engine', POLICE: 'Police', RECOVERY: 'Recovery' };
/** Vehicle-type icon from the project's icon library (lucide) — replaces the old text glyphs. */
export const KindIcon = ({ kind, size = 14, ...rest }) => { const I = BY_KIND[kind] || Car; return <I size={size} aria-hidden="true" {...rest} />; };
