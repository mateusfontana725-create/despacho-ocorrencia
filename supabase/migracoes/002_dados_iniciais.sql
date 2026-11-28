-- =====================================================================
-- Despacho COBOM — migração 002: naturezas iniciais (idempotente)
-- Edite à vontade depois pela tela de gestão.
-- =====================================================================
insert into public.naturezas (nome, prioridade_padrao) values
  ('Parada cardiorrespiratória', 'vermelho'),
  ('Dificuldade respiratória',   'vermelho'),
  ('Afogamento',                 'vermelho'),
  ('Ferimento por arma',         'vermelho'),
  ('Acidente de trânsito',       'vermelho'),
  ('Inconsciente / desmaio',     'vermelho'),
  ('Convulsão',                  'amarelo'),
  ('Trabalho de parto',          'amarelo'),
  ('Queda',                      'amarelo'),
  ('Queimadura',                 'amarelo'),
  ('Intoxicação',                'amarelo'),
  ('Mal súbito',                 'amarelo'),
  ('Dor abdominal',              'verde'),
  ('Ferimento leve',             'verde'),
  ('Transporte inter-hospitalar','verde'),
  ('Outros',                     'amarelo')
on conflict (nome) do nothing;
