import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  CoreAdminContext,
  Form,
  ResourceContextProvider,
  TestMemoryRouter,
} from "ra-core";
import { readCertificateInfo } from "./certificate-info";
import {
  FieldsMapInput,
  fieldsMapFromRows,
  rowsFromFieldsMap,
  validateFieldsMapRows,
} from "./fields-map-input";
import {
  CertificateStatus,
  SigningCertificatesInput,
} from "./signing-certificates";
import { stripNulls } from "../strip-nulls";

afterEach(cleanup);

// A throwaway self-signed certificate for an invented host (no private key).
const CERT_PEM = `-----BEGIN CERTIFICATE-----
MIIBqzCCARQCCQC3xATYhxLKTDANBgkqhkiG9w0BAQsFADAaMRgwFgYDVQQDDA9p
ZHAuZXhhbXBsZS5jb20wHhcNMjYxMjExMTAzMzE5WhcNMzYxMjA4MTAzMzE5WjAa
MRgwFgYDVQQDDA9pZHAuZXhhbXBsZS5jb20wgZ8wDQYJKoZIhvcNAQEBBQADgY0A
MIGJAoGBANA0H90513rLspIpJjrY7kU9bYKTccD36y03EQdVWv7QJayf8lRTYaLQ
C0sURm/xcyEzTC1pWOM7ua0SCZscsfqINzcsKZ6AiA8+5LaOHgxl12lqaLGPldIw
b2cVZMn5SAzdeiz7l6hozOP/GHBE0QgaR5mKwjkmtIU5mFpYfu+JAgMBAAEwDQYJ
KoZIhvcNAQELBQADgYEAg6MmRARwuiTs6f/4/clPJIjX4+gj7ZECahOgbsItk7r1
mGm3AWj40RQ+rYP86DHtTLHIONH9Eth/4SOpLF4r7zfkZj29EmAGGQy5ifdQzCUi
jpXNxVLNDVG4zHykq3R2ShUXHsZc9cHmHRsgTeJWgUdaXF4cLOIHNAPyUxHwOD4=
-----END CERTIFICATE-----`;

const NOT_BEFORE = "2026-12-11T10:33:19.000Z";
const NOT_AFTER = "2036-12-08T10:33:19.000Z";

describe("readCertificateInfo", () => {
  it("reads the validity and common name from a PEM", () => {
    const info = readCertificateInfo(CERT_PEM);
    expect(info?.notBefore.toISOString()).toBe(NOT_BEFORE);
    expect(info?.notAfter.toISOString()).toBe(NOT_AFTER);
    expect(info?.commonName).toBe("idp.example.com");
  });

  it("reads bare base64 DER and base64 of the PEM, as the server accepts", () => {
    const body = CERT_PEM.replace(/-----[A-Z ]+-----/g, "").replace(/\s/g, "");
    expect(readCertificateInfo(body)?.notAfter.toISOString()).toBe(NOT_AFTER);
    expect(readCertificateInfo(btoa(CERT_PEM))?.notAfter.toISOString()).toBe(
      NOT_AFTER,
    );
  });

  it("returns null for anything else", () => {
    expect(readCertificateInfo("")).toBeNull();
    expect(readCertificateInfo("not a certificate")).toBeNull();
    expect(readCertificateInfo(btoa("hello world"))).toBeNull();
  });
});

describe("CertificateStatus", () => {
  it("flags expired and soon-expiring certificates", () => {
    const { rerender } = render(
      <CertificateStatus value={CERT_PEM} now={new Date("2037-01-01")} />,
    );
    expect(screen.getByText("Expired")).toBeTruthy();

    rerender(
      <CertificateStatus value={CERT_PEM} now={new Date("2036-11-28")} />,
    );
    expect(screen.getByText(/Expires in 10 days/)).toBeTruthy();

    rerender(
      <CertificateStatus value={CERT_PEM} now={new Date("2030-01-01")} />,
    );
    expect(screen.queryByText(/Expire/)).toBeNull();
    expect(screen.getByText("CN=idp.example.com")).toBeTruthy();
  });

  it("warns about text the server will refuse", () => {
    render(<CertificateStatus value="garbage" />);
    expect(screen.getByText(/Not a readable X.509 certificate/)).toBeTruthy();
  });
});

describe("fieldsMap rows", () => {
  const stored = {
    email: "mail",
    given_name: ["givenName"],
    family_name: "",
    user_id: ["uid", "employeeNumber"],
    nested: { not: "editable" },
  };

  it("writes untouched rows back exactly as stored", () => {
    expect(fieldsMapFromRows(rowsFromFieldsMap(stored))).toEqual(stored);
  });

  it("keeps values it can't show as read-only rows", () => {
    const rows = rowsFromFieldsMap(stored);
    expect(rows.find((r) => r.field === "nested")?.editable).toBe(false);
    expect(rows.find((r) => r.field === "user_id")?.names).toEqual([
      "uid",
      "employeeNumber",
    ]);
  });

  it("writes one name as a string and several as a list, keeping a stored list a list", () => {
    const rows = rowsFromFieldsMap({ email: "mail", given_name: ["gn"] }).map(
      (row) => ({ ...row, touched: true }),
    );
    expect(fieldsMapFromRows(rows)).toEqual({
      email: "mail",
      given_name: ["gn"],
    });
    expect(
      fieldsMapFromRows([{ ...rows[0]!, names: ["mail", " email "] }]),
    ).toEqual({ email: ["mail", "email"] });
  });

  it("is null without rows, so the key is dropped on save", () => {
    expect(fieldsMapFromRows([])).toBeNull();
    expect(rowsFromFieldsMap(undefined)).toEqual([]);
  });

  it("refuses incomplete and duplicate rows", () => {
    const base = { key: 0, editable: true, touched: true };
    expect(
      validateFieldsMapRows([{ ...base, field: "", names: ["mail"] }]),
    ).toMatch(/profile field/);
    expect(
      validateFieldsMapRows([{ ...base, field: "email", names: [" "] }]),
    ).toMatch(/at least one SAML attribute/);
    expect(
      validateFieldsMapRows([
        { ...base, field: "email", names: ["a"] },
        { ...base, key: 1, field: "email", names: ["b"] },
      ]),
    ).toMatch(/more than once/);
    expect(
      validateFieldsMapRows(rowsFromFieldsMap({ family_name: "" })),
    ).toBeUndefined();
  });
});

function renderForm(
  options: Record<string, unknown>,
  children: React.ReactNode,
) {
  const onSubmit = vi.fn();
  render(
    <TestMemoryRouter>
      <CoreAdminContext>
        <ResourceContextProvider value="connections">
          <Form
            record={{ id: "con_1", strategy: "samlp", options }}
            onSubmit={onSubmit}
          >
            {children}
            <button type="submit">Submit</button>
          </Form>
        </ResourceContextProvider>
      </CoreAdminContext>
    </TestMemoryRouter>,
  );
  return onSubmit;
}

async function submittedOptions(onSubmit: ReturnType<typeof vi.fn>) {
  fireEvent.click(screen.getByText("Submit"));
  await waitFor(() => expect(onSubmit).toHaveBeenCalled());
  const [values] = onSubmit.mock.calls[0] ?? [];
  // What the connection edit page sends after its transform.
  const sent = stripNulls(values);
  return sent && typeof sent === "object" && "options" in sent
    ? sent.options
    : undefined;
}

describe("FieldsMapInput in the connection form", () => {
  it("submits an untouched mapping unchanged", async () => {
    const fieldsMap = { email: ["mail"], odd: 42 };
    const onSubmit = renderForm({ fieldsMap }, <FieldsMapInput />);
    await screen.findByDisplayValue("mail");
    expect(screen.getByText("42")).toBeTruthy();
    expect(await submittedOptions(onSubmit)).toEqual({ fieldsMap });
  });

  it("adds a mapping with a fallback attribute", async () => {
    const onSubmit = renderForm({}, <FieldsMapInput />);
    fireEvent.click(screen.getByText("Add mapping"));
    fireEvent.change(screen.getByLabelText("Profile field 1"), {
      target: { value: "department" },
    });
    fireEvent.change(screen.getByLabelText("SAML attribute 1.1"), {
      target: { value: "dept" },
    });
    fireEvent.click(screen.getByText("Fallback attribute"));
    fireEvent.change(screen.getByLabelText("SAML attribute 1.2"), {
      target: { value: "ou" },
    });
    expect(await submittedOptions(onSubmit)).toEqual({
      fieldsMap: { department: ["dept", "ou"] },
    });
  });

  it("removes fieldsMap from the options when the last mapping is removed", async () => {
    const onSubmit = renderForm(
      {
        fieldsMap: { email: "mail" },
        signInEndpoint: "https://idp.example.com/sso",
      },
      <FieldsMapInput />,
    );
    await screen.findByDisplayValue("mail");
    fireEvent.click(screen.getByLabelText("Remove mapping 1"));
    expect(await submittedOptions(onSubmit)).toEqual({
      signInEndpoint: "https://idp.example.com/sso",
    });
  });

  it("blocks the save while a row is incomplete", async () => {
    const onSubmit = renderForm({}, <FieldsMapInput />);
    fireEvent.click(screen.getByText("Add mapping"));
    fireEvent.change(screen.getByLabelText("Profile field 1"), {
      target: { value: "email" },
    });
    fireEvent.click(screen.getByText("Submit"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("SigningCertificatesInput", () => {
  it("shows each certificate's expiry and drops a cleared one on save", async () => {
    const onSubmit = renderForm(
      { signingCert: CERT_PEM, signingCerts: [CERT_PEM] },
      <SigningCertificatesInput />,
    );
    expect(await screen.findAllByTestId("certificate-status")).toHaveLength(2);

    const [primary] = screen.getAllByRole("textbox");
    if (!primary) throw new Error("no certificate input");
    fireEvent.change(primary, { target: { value: "" } });

    expect(await submittedOptions(onSubmit)).toEqual({
      signingCerts: [CERT_PEM],
    });
  });

  it("shows the expiry of a newly added certificate and submits it", async () => {
    const onSubmit = renderForm(
      { signingCert: CERT_PEM },
      <SigningCertificatesInput />,
    );
    expect(await screen.findAllByTestId("certificate-status")).toHaveLength(1);

    fireEvent.click(screen.getByLabelText("Add a signing certificate"));
    fireEvent.change(
      await screen.findByLabelText("Additional signing certificate 1"),
      { target: { value: CERT_PEM } },
    );
    await waitFor(() =>
      expect(screen.getAllByTestId("certificate-status")).toHaveLength(2),
    );
    expect(
      screen.getByLabelText("Remove additional signing certificate 1"),
    ).toBeTruthy();
    expect(await submittedOptions(onSubmit)).toEqual({
      signingCert: CERT_PEM,
      signingCerts: [CERT_PEM],
    });
  });
});
