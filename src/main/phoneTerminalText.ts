/**
 * PHONE-SERVICE r2 (P-4): the two terminal sentences a phone may end on, in the owner's own words
 * (owner instruction, 2026-12-04). One place, so the listener, the bridge and both pages cannot drift.
 *
 * 🔴 TWO DIFFERENT FACTS, TWO SENTENCES (text-context rule):
 * - ENDED: the session is over and NOTHING was attempted that might have been saved. Definite.
 * - UNCERTAIN: a Save was sent and its answer never arrived (lost response, closed listener, timeout). The
 *   product may or may not exist; the phone cannot know. The sentence promises neither, and the page that
 *   shows it disables Save — it must never invite an automatic second save that could create a duplicate.
 *
 * Neither names a token, a code, an address, a product id or any internal detail.
 */
export const PHONE_SESSION_ENDED_AR = "انتهت جلسة الهاتف. اطلب رمزاً جديداً من الصندوق.";

export const PHONE_SAVE_UNCERTAIN_AR =
  "تعذّر تأكيد الحفظ. قد يكون الصنف حُفظ بالفعل. تحقّق من قائمة الأصناف في الصندوق قبل إنشاء صنف جديد.";
