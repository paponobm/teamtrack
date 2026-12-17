-- WhatsApp contacts a Daily Work Report can be sent to (e.g. CEO, Manager). Managed by a Super Admin. New table only.
CREATE TABLE "work_report_whatsapp_contacts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "work_report_whatsapp_contacts_pkey" PRIMARY KEY ("id")
);
