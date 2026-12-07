import gazetteerJson from "../../../server/src/knowledge/gazetteer.v1.json" with { type: "json" };

export interface PlaceOption {
  key: string;
  name: string;
  lat: number;
  lng: number;
}

export const GAZETTEER_VERSION = gazetteerJson.version;

export const DEFAULT_PLACES: readonly PlaceOption[] = gazetteerJson.places.map((place) => ({
  key: place.key,
  name: place.name,
  lat: place.lat,
  lng: place.lng
}));
