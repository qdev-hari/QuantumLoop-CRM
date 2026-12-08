import { z } from "zod";
import { optId, str } from "../../lib/validate";

/** A number as typed: the form rules (service.readInvoiceForm) decide what blank and bad values mean. */
const numeric = z.union([z.number(), z.string().max(50)]).nullish();

export const invoiceItemBody = z.object({
  name: z.string().max(1000).nullish(),
  code: z.string().max(200).nullish(),
  qty: numeric,
  rate: numeric,
  taxPct: numeric,
});

export const invoiceBody = z.object({
  invoiceNo: str(100),
  invoiceDate: str(100),
  companyId: optId,
  billName: str(500),
  billAddress: str(2000),
  billGstin: str(50),
  billPan: str(50),
  billWebsite: str(500),
  billContactName: str(300),
  billContactEmail: str(300),
  billContactPhone: str(100),
  shipName: str(500),
  shipAddress: str(2000),
  shipGstin: str(50),
  shipPan: str(50),
  shipWebsite: str(500),
  shipState: str(200),
  notes: str(10_000),
  terms: str(20_000),
  cgstPct: numeric,
  sgstPct: numeric,
  igstPct: numeric,
  receivedAmount: numeric,
  items: z.array(invoiceItemBody).max(500).default([]),
  // The renewal this invoice is for, when it was started from one.
  renewalId: optId.optional(),
});

export const settingsBody = z.object({
  name: str(500),
  addressLines: str(2000),
  website: str(500),
  gstin: str(50),
  pan: str(50),
  bankName: str(300),
  ifsc: str(50),
  accountNo: str(100),
  bankBranch: str(300),
  upiId: str(200),
  defaultTerms: str(20_000),
  defaultNotes: str(10_000),
  invoicePrefix: str(30),
});

export const listQuery = z.object({
  q: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
