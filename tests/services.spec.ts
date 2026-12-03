import { describe, expect, it } from "vitest";
import { normalizeServicesUrl } from "../src/worker";
import { getServicesBase, servicesEnabled, setServicesBase } from "../src/app/util/env";

describe("companion services config", () => {
  it("accepts only an absolute http(s) URL without credentials, query or fragment", () => {
    expect(normalizeServicesUrl("https://svc.example.com:9443/")).toBe("https://svc.example.com:9443");
    expect(normalizeServicesUrl(" https://svc.example.com/base ")).toBe("https://svc.example.com/base");
    expect(normalizeServicesUrl("")).toBeNull();
    expect(normalizeServicesUrl(undefined)).toBeNull();
    expect(normalizeServicesUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeServicesUrl("https://user:pw@svc.example.com")).toBeNull();
    expect(normalizeServicesUrl("https://svc.example.com/?x=1")).toBeNull();
  });

  it("hides the optional features until a base URL is configured", () => {
    setServicesBase(null);
    expect(servicesEnabled()).toBe(false);
    setServicesBase("https://svc.example.com:9443/");
    expect(getServicesBase()).toBe("https://svc.example.com:9443");
    expect(servicesEnabled()).toBe(true);
    setServicesBase("not a url");
    expect(servicesEnabled()).toBe(false);
  });
});
