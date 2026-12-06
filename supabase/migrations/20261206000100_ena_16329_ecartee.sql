-- 6/12 : décision de Ramos (choix A de la réunion du 6/12) : la stratégie ENA 15 min #16329 est écartée
-- (4 stops sur 7 trades réels depuis le 3/12). Même effet que le déclassement automatique « déçue en réel » :
-- elle sort des plans et ne revient qu'après une nouvelle validation. Une seule ligne touchée.
update public.research
   set verdict = 'déçue en réel',
       why = 'écartée par Ramos le 6/12 : 4 stops sur 7 trades réels depuis le 3/12'
 where id = 16329
   and verdict is distinct from 'déçue en réel';
