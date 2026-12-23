CREATE OR REPLACE FUNCTION public.user_has_org_permission(p_permission_key text)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT COALESCE(
    (SELECT true WHERE public.has_role(auth.uid(), 'admin')),
    (SELECT public.has_feature_permission(
      CASE p_permission_key
        WHEN 'see_unassigned_cards'   THEN 'leads.view_unassigned'
        WHEN 'see_subordinates_cards' THEN 'leads.view_subordinates'
        WHEN 'see_general_info'       THEN 'leads.view_general_info'
        WHEN 'see_all_leads'          THEN 'leads.view_all'
        WHEN 'can_delete_leads'       THEN 'leads.delete'
      END
    )),
    false
  )
$function$;
