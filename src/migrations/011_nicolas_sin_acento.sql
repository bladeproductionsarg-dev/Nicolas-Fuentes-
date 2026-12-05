-- El nombre se escribe "Nicolas", sin acento.
UPDATE settings SET business_name = 'Nicolas Fuentes' WHERE id = 1 AND business_name = 'Nicolás Fuentes';
UPDATE settings SET base_label = replace(base_label, 'Nicolás', 'Nicolas') WHERE id = 1 AND base_label LIKE '%Nicolás%';
