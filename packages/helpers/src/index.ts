export { default as dither } from "./dither/dither";

export {
  default as deviceList,
  deviceByKind,
  deviceKindHasFeature,
  deviceByDeviceName,
} from "./deviceList";
export { applications, applicationsByKind } from "./epaper/applications";
export {
  GOOGLE_CALENDAR_PERMISSION,
  isBuiltinGoogleCalendar,
  paperRequiresGoogleCalendar,
} from "./epaper/googleCalendar";
