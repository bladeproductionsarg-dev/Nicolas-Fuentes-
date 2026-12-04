-- Datos del negocio de Nicolás Fuentes (solo si siguen los valores de ejemplo).
UPDATE settings SET business_name = 'Nicolás Fuentes' WHERE id = 1 AND business_name = 'Viajes Privados';
UPDATE settings SET business_phone = '+54 9 11 4071-9325'
 WHERE id = 1 AND (business_phone IS NULL OR business_phone = '' OR regexp_replace(business_phone, '\D', '', 'g') IN ('1140719325', '5491140719325', '91140719325'));
