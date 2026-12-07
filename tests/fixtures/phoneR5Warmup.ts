import { SellScreen } from "../../src/renderer/screens/SellScreen";
import { InvoiceSheet } from "../../src/renderer/screens/invoices/InvoiceSheet";

Object.assign(window, { phoneR5Modules: { SellScreen, InvoiceSheet }, phoneR5Ready: true });
