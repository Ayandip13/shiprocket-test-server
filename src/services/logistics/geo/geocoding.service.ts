export interface GeocodeInput {
  addressLine1: string;
  city: string;
  state: string;
  pincode: string;
  landmark?: string;
}

export interface GeocodeResult {
  found: boolean;
  latitude?: number;
  longitude?: number;
  geocodingStatus: 'verified' | 'failed' | 'unverified';
  geocodingProvider: string;
  accuracyMeters?: number;
  verifiedAt?: Date;
  notes?: string;
}

// Deterministic known West Bengal locality fixtures for zero-cost mock geocoding
const KNOWN_LOCALITIES: Array<{
  match: RegExp;
  latitude: number;
  longitude: number;
  label: string;
}> = [
  { match: /college\s*street|bankim\s*chatterjee|700073/i, latitude: 22.5762, longitude: 88.3639, label: 'College Street, Kolkata' },
  { match: /park\s*street|700016/i, latitude: 22.5535, longitude: 88.3526, label: 'Park Street, Kolkata' },
  { match: /salt\s*lake|sector\s*v|700091/i, latitude: 22.5726, longitude: 88.4316, label: 'Salt Lake Sector V, Kolkata' },
  { match: /shyambazar|700004/i, latitude: 22.6015, longitude: 88.3733, label: 'Shyambazar, Kolkata' },
  { match: /jadavpur|700032/i, latitude: 22.4989, longitude: 88.3714, label: 'Jadavpur, Kolkata' },
  { match: /sodepur|panihati|700110/i, latitude: 22.6987, longitude: 88.3895, label: 'Sodepur, Kolkata' },
  { match: /khardaha|700114/i, latitude: 22.7124, longitude: 88.3765, label: 'Khardaha, Kolkata' },
  { match: /naihati|743165/i, latitude: 22.8895, longitude: 88.4220, label: 'Naihati, North 24 Parganas' },
  { match: /krishnanagar|741101/i, latitude: 23.4013, longitude: 88.5021, label: 'Krishnanagar, Nadia' },
  { match: /siliguri|734001/i, latitude: 26.7271, longitude: 88.3953, label: 'Siliguri, West Bengal' },
  { match: /durgapur|713201/i, latitude: 23.5204, longitude: 87.3119, label: 'Durgapur, West Bengal' },
];

export async function geocodeAddress(input: GeocodeInput): Promise<GeocodeResult> {
  const combined = `${input.addressLine1} ${input.landmark || ''} ${input.city} ${input.pincode}`;

  for (const loc of KNOWN_LOCALITIES) {
    if (loc.match.test(combined)) {
      return {
        found: true,
        latitude: loc.latitude,
        longitude: loc.longitude,
        geocodingStatus: 'verified',
        geocodingProvider: 'mock',
        accuracyMeters: 50,
        verifiedAt: new Date(),
        notes: `Matched mock locality fixture: ${loc.label}`,
      };
    }
  }

  // Never fabricate PIN-centroid coordinates as exact doorstep coordinates
  return {
    found: false,
    geocodingStatus: 'unverified',
    geocodingProvider: 'mock',
    notes: 'Exact coordinates not found in mock geocoder; please pin or enter coordinates manually.',
  };
}

