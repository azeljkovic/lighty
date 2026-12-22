import { customRequest } from "./customRequest.js";
import type {
  BodyRequestFunction,
  BodylessMethodConfig,
  BodylessRequestFunction,
  MethodConfig,
} from "./types.js";

export const getRequest = function getRequest(
  url: string,
  config: BodylessMethodConfig = {},
) {
  return customRequest({ ...config, method: "GET", url });
} as BodylessRequestFunction;

export const postRequest = function postRequest(
  url: string,
  config: MethodConfig = {},
) {
  return customRequest({ ...config, method: "POST", url });
} as BodyRequestFunction;

export const putRequest = function putRequest(
  url: string,
  config: MethodConfig = {},
) {
  return customRequest({ ...config, method: "PUT", url });
} as BodyRequestFunction;

export const patchRequest = function patchRequest(
  url: string,
  config: MethodConfig = {},
) {
  return customRequest({ ...config, method: "PATCH", url });
} as BodyRequestFunction;

export const deleteRequest = function deleteRequest(
  url: string,
  config: BodylessMethodConfig = {},
) {
  return customRequest({ ...config, method: "DELETE", url });
} as BodylessRequestFunction;

export const headRequest = function headRequest(
  url: string,
  config: BodylessMethodConfig = {},
) {
  return customRequest({ ...config, method: "HEAD", url });
} as BodylessRequestFunction;

export const optionsRequest = function optionsRequest(
  url: string,
  config: BodylessMethodConfig = {},
) {
  return customRequest({ ...config, method: "OPTIONS", url });
} as BodylessRequestFunction;
