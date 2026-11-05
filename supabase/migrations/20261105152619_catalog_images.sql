-- Private bucket: only the guarded API uses the service role to access objects.
-- Public menu delivery will require a separate, explicitly authorized design.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('catalog-images', 'catalog-images', false, 5242880, ARRAY['image/jpeg','image/png','image/webp']);
