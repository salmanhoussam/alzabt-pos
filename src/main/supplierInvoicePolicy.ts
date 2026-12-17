import { DomainError } from "../domain/errors";

/**
 * Supplier-invoice photo processing is unavailable in this build. Every supplier-invoice IPC entry in
 * main (ipcHandlers.ts) calls this FIRST — before a picker, an OCR engine or a staged invoice is
 * touched.
 *
 * OCR R4.4 (2026-12-17): moved unchanged out of ipcHandlers.ts into its own module so that a TEST
 * module can substitute the refusal (vi.mock) and run the original four readInvoicePhoto IPC test
 * contracts through the real handler, envelope, authorization and validation. Production has no
 * switch, option or environment flag that changes this: nothing in the build replaces it.
 */
export function refuseSupplierInvoiceProcessing(): void {
  throw new DomainError("NOT_AVAILABLE", "Supplier invoice photo processing is not available on this terminal");
}
