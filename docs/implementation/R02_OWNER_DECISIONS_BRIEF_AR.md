# R02 — قرارات المالك اللازمة لنموذج Account Consent/Revocation والاستعادة

**الحالة:** `ANALYSIS_ONLY / DESIGN_ONLY` — ورقة قرارات للمالك؛ **لا كود، ولا migration، ولا route/UI، ولا تغيير في الحكم.** المصدر: w489، `docs/implementation/workstreams/v10-r02-account-consent-revocation-model-analysis.md` §8؛ الحالة نفسها ثابتة على `939638b0` حسب w557.
**الجلسة/المهمة:** SW-567 / P0-12 / delivery-review · **التاريخ:** 2026-12-23 (Asia/Dubai)

> **الوضع الحالي:** `restoreDrill` **blocked** بسبب **2 blockers فقط** هما `restoreDrill/account_manifest_missing`: واحد على `sourceBefore.account` وواحد على `targetAfter.account`. المنتج لا يحفظ account-scoped consent state أو consent epoch أو revocation epoch/list، والأرشيف المعزول يحذف كل صفوف الحسابات (0 accounts في الـtarget). **لا يجوز استنتاج موافقة الحساب؛ غياب قرار المالك = استمرار Blocked.**

## القرارات الثلاثة عشر (OD-1…OD-13)

| ID | القرار | الموصى به | الأثر إذا اعتُمد | حاجز موافقة حقيقي؟ |
|---|---|---|---|---|
| **OD-1** | سياسة إدراج الأرشيف (D1/D2) | **D1:** اسمح لأرشيف full-DB المعزول بحمل **minimal account-security ledger فقط** (state + revocation + audit؛ بلا accounts/identities/sessions/credentials). | **المفتاح:** الطريق الصادق الوحيد لإنتاج `sourceBefore.account` و`targetAfter.account`. **D2** (إبقاء الأرشيف بلا حسابات) يعني بقاء الـ2 blockers للأبد وعدم تأهيل R02/C4. | **نعم — المفتاح** |
| **OD-2** | تعريف account consent | consent صريح من صاحب الحساب لمعالجة account-scoped backup/restore؛ حدّد من يمنح/يسحب، وأين يُعرض، وما معنى السحب؛ backfill = `not_recorded`. | بلا تعريف حقيقي لا يمكن إصدار `consentEpoch` صادق. **لا تستخدم capture consent** ولا تكتب `consentEpoch:0` بلا دلالة. | **نعم — لا تُستنتج** |
| **OD-3** | نطاق الحساب وتعدد الحسابات | نطاق صريح واحد (owner account) مع `revoked[]` لـ account-scope tombstones، وأضف multi-account test. | الـevaluator يقبل account object واحدًا لكل side؛ يجب اختيار scope بوعي وعدم افتراض حساب واحد. | لا — تصميم |
| **OD-4** | المعرّف داخل الأرشيف | قلّل الهوية الخام: `account_ref` مستعار موثّق / HMAC إن أُقرّ D1. | `shall_accounts.id` هوية شبه شخصية؛ الـhash pseudonymization وليس anonymization. | لا — خصوصية |
| **OD-5** | ما الذي يزيد كل epoch | grant/withdraw للـconsent → `consentEpoch` +1؛ `revocationEpoch` +1 فقط عند account revoke/delete، وفق الجدول الصريح. | بدون ذلك تصبح الأرقام بلا معنى؛ لا تزد epochs لمسارات غير ذات صلة. | لا — ميكانيك |
| **OD-6** | دلالات lifecycle | أضف `deleted`؛ `revoked`/`deleted` نهائيان؛ لا activation إلا لـ active + consent granted + not revoked؛ **ولا تفعيل عبر restore**. | يمنع resurrection؛ يجب تحديد mapping الحالات القائمة (مثل `disabled`). | لا — يعتمد OD-2 |
| **OD-7** | سياسة النسخ القديمة | **ارفض** restore إذا كانت epochs/revocations في الأرشيف أقدم من current host ledger؛ لا merge-forward افتراضي. | يمنع stale replay؛ يتطلب preflight gate؛ الـevaluator يبقى بلا تغيير. | لا |
| **OD-8** | نطاق revocation list | account-lifecycle tombstones فقط؛ لا تدمج device/session/share/domain revocations في `revoked[]`. | لا تخلط الـ3 domain epochs أو device ledger، ولا تعيد تسميتها كأنها account revocation. | لا |
| **OD-9** | تسمية/ملكية envelope `accountId` | أبقِ legacy `users.id` ownership tag كما هو، وافصله عن evaluator accountId. | يحفظ verifiability لـV7 backups؛ لا تستخدم envelope id كـaccountId. | لا |
| **OD-10** | redaction في مسارات backup الأخرى | صنّف السجل الأمني الجديد صراحةً في V7 safe snapshot / legacy path؛ عالج F06/F08 كمسارات منفصلة ولا تفترض أن V7 آمن. | V7 الحالي يحتفظ بصفوف account/identity، وlegacy يشمل sessions؛ القرار قرار خصوصية صريح. | لا — خصوصية |
| **OD-11** | fate of w411 caller-supplied helper | أبقِه exported diagnostic/contract fixture بـ`productModel:'absent'`؛ **لا يدخل default flow أبدًا** (أو أزل بعد v2). | يمنع تمرير قيم يختارها المستدعي كدليل منتج. | لا |
| **OD-12** | معيار القبول والـwiring | إن D1: موّل route/UI/app.js wiring + independent real-receipt validation. إن D2: سجّل R02 blocked رسميًا أو غيّر criterion بقرار صريح. | `W350-R02-RESIDUAL` يحتاج أيضًا wiring وindependent sign-off بعد النموذج. | لا — اعتماد/تفويض المالك |
| **OD-13** | audit/PII | append-only audit دائم؛ actor معرّف pseudo/anonymous؛ إظهار consent/revocation لصاحب الحساب؛ consent text/versioning. | سياسة retention وPII؛ راجع أيضاً OD-4 وOD-10. | لا — قرار خصوصية |

## ماذا يعني هذا عمليًا؟

- **OD-1 هو المفتاح:** بدون اختيار D1 لا يمكن إنتاج `targetAfter.account` ولا `sourceBefore.account` بصدق؛ وD2 يعني أن R02 يبقى **Blocked**.
- **OD-2 هو حاجز الموافقة الحقيقي:** لا يفترض المنتج أو الوكيل موافقة الحساب، ولا يحوّل capture consent أو domain epochs إلى consent. إن لم تُعرَّف الموافقة وتُسجَّل عبر transition حقيقي فلا `consentEpoch` صادق.
- **لا تُنفَّذ OD-3…OD-13 قبل OD-1:** باقي الجدول تصميم/ميكانيك/خصوصية يعتمد على سياسة الأرشيف وتعريف الموافقة. الـmigration prefix غير مُخصَّص بعد، ولا يوجد أي account code أو route/UI wiring.
- **الحكم الحالي:** `restoreDrill` blocked بـ**2 `account_manifest_missing`** فقط؛ وw489 design-only؛ و`W350-R02-RESIDUAL` ما زال **Open High**. هذا الموجز لا يمنح موافقة ولا يغيّر أي حالة.
