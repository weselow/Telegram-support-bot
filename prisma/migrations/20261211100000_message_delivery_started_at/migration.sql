-- Когда сообщение стало «доставляется»; старые записи — NULL, срок для них не показывается
ALTER TABLE "messages_map" ADD COLUMN "delivery_started_at" TIMESTAMP(3);
