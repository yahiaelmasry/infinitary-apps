import type { CoreInvokeChannel, InvokeRequest, InvokeResponse } from "@shared/ipc";
import type { CoreServices } from "../coreServices";

type DeviceCustomHandlers = {
  [C in Extract<
    CoreInvokeChannel,
    | "inf:devices:custom:address"
    | "inf:devices:custom:profiles"
    | "inf:devices:custom:review"
    | "inf:devices:custom:connect"
    | "inf:devices:custom:check"
    | "inf:devices:custom:discover"
    | "inf:devices:custom:cancel"
    | "inf:devices:custom:save"
    | "inf:devices:custom:recheck"
  >]: (...args: InvokeRequest<C>) => Promise<InvokeResponse<C>> | InvokeResponse<C>;
};

// The key rides connect once and is parsed out of the answer before it returns.
export function deviceCustomHandlers(services: CoreServices): DeviceCustomHandlers {
  return {
    "inf:devices:custom:address": (deviceId, baseUrl) =>
      services.deviceSignIns.custom(deviceId, "inf:sign-ins:custom-address", [baseUrl]),
    "inf:devices:custom:profiles": (deviceId) =>
      services.deviceSignIns.custom(deviceId, "inf:sign-ins:custom-profiles", []),
    "inf:devices:custom:review": (deviceId, baseUrl, mode, pem) =>
      services.deviceSignIns.custom(deviceId, "inf:sign-ins:custom-review", [baseUrl, mode, pem]),
    "inf:devices:custom:connect": (deviceId, input) =>
      services.deviceSignIns.custom(deviceId, "inf:sign-ins:custom-connect", [input]),
    "inf:devices:custom:check": (deviceId, draftId, modelId) =>
      services.deviceSignIns.custom(deviceId, "inf:sign-ins:custom-check", [draftId, modelId]),
    "inf:devices:custom:discover": (deviceId, draftId) =>
      services.deviceSignIns.custom(deviceId, "inf:sign-ins:custom-discover", [draftId]),
    "inf:devices:custom:cancel": (deviceId, draftId) =>
      services.deviceSignIns.custom(deviceId, "inf:sign-ins:custom-cancel", [draftId]),
    "inf:devices:custom:save": (deviceId, draftId, paused) =>
      services.deviceSignIns.custom(deviceId, "inf:sign-ins:custom-save", [draftId, paused]),
    "inf:devices:custom:recheck": (deviceId, accountId) =>
      services.deviceSignIns.custom(deviceId, "inf:sign-ins:custom-recheck", [accountId]),
  };
}
