-- Seed (ADR 014): системна категорія «Інше» — лише якщо її ще немає.

INSERT INTO categories (name, name_normalized, is_default)
SELECT 'Інше', 'інше', 1
WHERE NOT EXISTS (SELECT 1 FROM categories WHERE is_default = 1);
