\set ON_ERROR_STOP on
DO $$
DECLARE signature text;
BEGIN
 IF current_database() IS DISTINCT FROM 'saas_delivery_geo_test' OR current_setting('saas.isolated_geo_test',true) IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Wrong database'; END IF;
 IF to_regtype('extensions.geometry') IS NULL OR to_regtype('extensions.geography') IS NULL THEN RAISE EXCEPTION 'Missing spatial type'; END IF;
 FOREACH signature IN ARRAY ARRAY[
  'extensions.st_isempty(extensions.geometry)', 'extensions.st_srid(extensions.geometry)',
  'extensions.st_ndims(extensions.geometry)', 'extensions.st_isvalid(extensions.geometry,integer)',
  'extensions.st_npoints(extensions.geometry)', 'extensions.st_numgeometries(extensions.geometry)',
  'extensions.st_nrings(extensions.geometry)', 'extensions.st_coveredby(extensions.geometry,extensions.geometry)',
  'extensions.st_makeenvelope(double precision,double precision,double precision,double precision,integer)',
  'extensions.st_area(extensions.geography,boolean)', 'extensions.st_geometrytype(extensions.geometry)',
  'extensions.st_y(extensions.geometry)', 'extensions.st_x(extensions.geometry)',
  'extensions.st_covers(extensions.geometry,extensions.geometry)',
  'extensions.st_dwithin(extensions.geography,extensions.geography,double precision,boolean)',
  'extensions.st_distance(extensions.geography,extensions.geography,boolean)',
  'extensions.st_setsrid(extensions.geometry,integer)', 'extensions.st_makepoint(double precision,double precision)'
 ] LOOP
  IF to_regprocedure(signature) IS NULL THEN RAISE EXCEPTION 'Missing signature: %',signature; END IF;
  RAISE NOTICE 'SIGNATURE_PASS: %',signature;
 END LOOP;
END $$;
