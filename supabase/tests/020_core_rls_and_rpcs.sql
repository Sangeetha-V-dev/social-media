-- profiles, subscription_plans, workspaces, workspace_members,
-- workspace_invitations: policy matrix per role, and the workspace RPCs.
begin;
select no_plan();

select tests.create_fixtures();

-- ===========================================================================
-- profiles
-- ===========================================================================
select is(
  (select count(*) from public.profiles p where p.id = tests.id('a_owner')), 1::bigint,
  'the auth trigger created a profile for a new user');
select is(
  (select full_name from public.profiles p where p.id = tests.id('a_owner')), 'A Owner',
  'the profile takes full_name from the sign-up metadata');

select is(tests.run_as('a_viewer', $$select 1 from public.profiles$$), 'rows:1', 'profiles: a user sees only the own row');
select is(tests.run_as('a_viewer', $$select 1 from public.profiles where id = tests.id('a_owner')$$), 'rows:0',
  'profiles: a team mate''s row is not readable directly');
select is(tests.run_as('a_viewer', $$update public.profiles set full_name = 'New', theme = 'dark' where id = tests.id('a_viewer')$$),
  'rows:1', 'profiles: a user updates the own row');
select is(tests.run_as('a_viewer', $$update public.profiles set full_name = 'Hacked' where id = tests.id('a_owner')$$),
  'rows:0', 'profiles: a user cannot update another row');
select is(tests.run_as('a_viewer', $$update public.profiles set id = gen_random_uuid() where id = tests.id('a_viewer')$$),
  'error:42501', 'profiles: id is not updatable');
select is(tests.run_as('a_viewer', $$update public.profiles set theme = 'neon' where id = tests.id('a_viewer')$$),
  'error:23514', 'profiles: theme is restricted to light, dark, system');
select is(tests.run_as('a_viewer', $$update public.profiles set default_workspace_id = tests.id('ws_a') where id = tests.id('a_viewer')$$),
  'rows:1', 'profiles: default workspace may be a workspace the user belongs to');
select is(tests.run_as('a_viewer', $$update public.profiles set default_workspace_id = tests.id('ws_b') where id = tests.id('a_viewer')$$),
  'error:42501', 'profiles: default workspace cannot be a foreign workspace');
select is(tests.run_as('a_viewer', $$insert into public.profiles (id) values (gen_random_uuid())$$),
  'error:42501', 'profiles: no insert with a user session');
select is(tests.run_as('a_viewer', $$delete from public.profiles where id = tests.id('a_viewer')$$),
  'error:42501', 'profiles: no delete with a user session');

-- ===========================================================================
-- subscription_plans
-- ===========================================================================
select is(tests.run_as('outsider', $$select 1 from public.subscription_plans$$), 'rows:3',
  'plans: any signed-in user reads the active plans');
update public.subscription_plans set is_active = false where code = 'business';
select is(tests.run_as('outsider', $$select 1 from public.subscription_plans$$), 'rows:2',
  'plans: inactive plans are hidden');
select is(tests.run_as('a_owner', $$update public.subscription_plans set name = 'x'$$), 'error:42501', 'plans: no update');
select is(tests.run_as('a_owner', $$delete from public.subscription_plans$$), 'error:42501', 'plans: no delete');
select is(tests.run_as('a_owner', $$insert into public.subscription_plans (code, name, limits) values ('x', 'x', '{}')$$),
  'error:42501', 'plans: no insert');

-- ===========================================================================
-- workspaces
-- ===========================================================================
select is(tests.run_as(u, $$select 1 from public.workspaces$$), 'rows:1', format('workspaces: %s sees exactly the own workspace', u))
from unnest(array['a_owner', 'a_admin', 'a_editor', 'a_contributor', 'a_viewer']) u;

select is(tests.run_as(u, $$update public.workspaces set name = 'Renamed', approval_required = true where id = tests.id('ws_a')$$),
  expected, format('workspaces: update by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'), ('a_editor', 'rows:0'),
             ('a_contributor', 'rows:0'), ('a_viewer', 'rows:0')) t (u, expected);

select is(tests.run_as('a_owner', format($$update public.workspaces set %s where id = tests.id('ws_a')$$, c)),
  'error:42501', format('workspaces: column not writable with a user session: %s', c))
from unnest(array[
  $$plan_id = plan_id$$, $$subscription_status = 'active'$$, $$billing_customer_id = 'cus_x'$$,
  $$billing_subscription_id = 'sub_x'$$, $$current_period_end = now()$$, $$owner_id = owner_id$$,
  $$slug = 'other-slug'$$, $$deleted_at = now()$$]) c;

select is(tests.run_as('a_owner', $$insert into public.workspaces (name, slug, owner_id, plan_id)
  select 'Direct', 'direct-insert', tests.id('a_owner'), id from public.subscription_plans limit 1$$),
  'error:42501', 'workspaces: no direct insert, even for an owner');
select is(tests.run_as('a_owner', $$delete from public.workspaces where id = tests.id('ws_a')$$),
  'error:42501', 'workspaces: no direct delete, even for the owner');

-- ===========================================================================
-- workspace_members
-- ===========================================================================
select is(tests.run_as(u, $$select 1 from public.workspace_members$$), 'rows:5', format('members: %s sees the 5 members of the own workspace', u))
from unnest(array['a_owner', 'a_viewer']) u;

select is(tests.run_as('a_owner', $$insert into public.workspace_members (workspace_id, user_id, role)
  values (tests.id('ws_a'), tests.id('outsider'), 'admin')$$), 'error:42501', 'members: no direct insert');
select is(tests.run_as('a_owner', $$update public.workspace_members set role = 'viewer' where id = tests.id('a_member_admin')$$),
  'error:42501', 'members: no direct role update (set_member_role only)');
select is(tests.run_as('a_viewer', $$update public.workspace_members set role = 'owner' where id = tests.id('a_member_viewer')$$),
  'error:42501', 'members: a viewer cannot promote themself');
select is(tests.run_as('a_admin', $$delete from public.workspace_members where id = tests.id('a_member_viewer')$$),
  'rows:0', 'members: an admin cannot delete another member directly (remove_member only)');
select is(tests.run_as('a_viewer', $$delete from public.workspace_members where id = tests.id('a_member_viewer')$$),
  'rows:1', 'members: a member can leave');
select is(tests.run_as('a_owner', $$delete from public.workspace_members where id = tests.id('a_member_owner')$$),
  'rows:0', 'members: the owner cannot leave');

select throws_ok(
  $$insert into public.workspace_members (workspace_id, user_id, role) values (tests.id('ws_a'), tests.id('outsider'), 'owner')$$,
  '23505', null, 'members: a workspace cannot have two owners');
select throws_ok(
  $$insert into public.workspace_members (workspace_id, user_id, role) values (tests.id('ws_a'), tests.id('a_viewer'), 'editor')$$,
  '23505', null, 'members: a user is in a workspace only once');

-- A suspended member loses access at once.
update public.workspace_members set status = 'suspended' where id = tests.id('a_member_editor');
select is(tests.run_as('a_editor', $$select 1 from public.workspaces$$), 'rows:0', 'members: a suspended member sees no workspace');
select is(tests.run_as('a_editor', $$select 1 from public.posts$$), 'rows:0', 'members: a suspended member sees no posts');
update public.workspace_members set status = 'active' where id = tests.id('a_member_editor');

-- ===========================================================================
-- workspace_invitations
-- ===========================================================================
select is(tests.run_as(u, $$select 1 from public.workspace_invitations$$), expected, format('invitations: select by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'), ('a_editor', 'rows:0'),
             ('a_contributor', 'rows:0'), ('a_viewer', 'rows:0')) t (u, expected);

select is(tests.run_as(u, format($$insert into public.workspace_invitations (workspace_id, email, role, token_hash, invited_by)
  values (tests.id('ws_a'), 'new@test.local', 'viewer', 'hash-new', tests.id(%L))$$, u)),
  expected, format('invitations: insert by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'), ('a_editor', 'error:42501'),
             ('a_contributor', 'error:42501'), ('a_viewer', 'error:42501')) t (u, expected);

select is(tests.run_as('a_admin', $$insert into public.workspace_invitations (workspace_id, email, role, token_hash, invited_by)
  values (tests.id('ws_a'), 'new@test.local', 'viewer', 'hash-new', tests.id('a_owner'))$$),
  'error:42501', 'invitations: invited_by must be the caller');
select is(tests.run_as('a_admin', $$insert into public.workspace_invitations (workspace_id, email, role, token_hash, invited_by)
  values (tests.id('ws_a'), 'new@test.local', 'owner', 'hash-new', tests.id('a_admin'))$$),
  'error:23514', 'invitations: nobody can be invited as owner');
select is(tests.run_as('a_admin', $$insert into public.workspace_invitations (workspace_id, email, role, token_hash, invited_by)
  values (tests.id('ws_a'), 'New@Test.local', 'viewer', 'hash-new', tests.id('a_admin'))$$),
  'error:23514', 'invitations: email must be stored lower-case');
select is(tests.run_as('a_admin', $$insert into public.workspace_invitations (workspace_id, email, role, token_hash, invited_by)
  values (tests.id('ws_a'), 'invitee-a@test.local', 'viewer', 'hash-new', tests.id('a_admin'))$$),
  'error:23505', 'invitations: one pending invitation per email and workspace');
select is(tests.run_as('a_admin', $$insert into public.workspace_invitations (workspace_id, email, role, token_hash, invited_by, status)
  values (tests.id('ws_a'), 'new@test.local', 'viewer', 'hash-new', tests.id('a_admin'), 'accepted')$$),
  'error:42501', 'invitations: status cannot be chosen on insert');

select is(tests.run_as(u, $$update public.workspace_invitations set status = 'revoked' where id = tests.id('a_invitation')$$),
  expected, format('invitations: revoke by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'), ('a_editor', 'rows:0'),
             ('a_contributor', 'rows:0'), ('a_viewer', 'rows:0')) t (u, expected);
select is(tests.run_as('a_admin', $$update public.workspace_invitations set status = 'accepted' where id = tests.id('a_invitation')$$),
  'error:42501', 'invitations: an admin cannot mark an invitation accepted');
select is(tests.run_as('a_admin', $$update public.workspace_invitations set email = 'me@test.local' where id = tests.id('a_invitation')$$),
  'error:42501', 'invitations: email is not updatable');

select is(tests.run_as(u, $$delete from public.workspace_invitations where id = tests.id('a_invitation')$$),
  expected, format('invitations: delete by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'), ('a_editor', 'rows:0'),
             ('a_contributor', 'rows:0'), ('a_viewer', 'rows:0')) t (u, expected);

-- ===========================================================================
-- create_workspace
-- ===========================================================================
select is(tests.run_as_msg('anon', $$select public.create_workspace('Anon', 'anon-space', 'UTC')$$) like 'error:permission denied%',
  true, 'create_workspace: anon cannot call it');
select is(tests.run_as_msg('unverified', $$select public.create_workspace('Nope', 'nope-space', 'UTC')$$),
  'error:FORBIDDEN:email_not_verified', 'create_workspace: needs a verified email');
select is(tests.run_as_msg('outsider', $$select public.create_workspace('X', 'valid-slug', 'UTC')$$),
  'error:VALIDATION:name_length', 'create_workspace: name too short');
select is(tests.run_as_msg('outsider', $$select public.create_workspace('Fine name', 'No Spaces!', 'UTC')$$),
  'error:VALIDATION:slug_format', 'create_workspace: slug format');
select is(tests.run_as_msg('outsider', $$select public.create_workspace('Fine name', 'fine-slug', 'Mars/Olympus')$$),
  'error:VALIDATION:timezone_unknown', 'create_workspace: unknown timezone');
select is(tests.run_as_msg('outsider', $$select public.create_workspace('Fine name', 'test-ws-a', 'UTC')$$),
  'error:CONFLICT:slug_taken', 'create_workspace: slug already used');

select is(tests.exec_as('outsider', $$select public.create_workspace('  Outsider Space ', 'Outsider-Space', 'Asia/Kolkata')$$),
  'rows:1', 'create_workspace: happy path');
select is(
  (select row(w.name, w.slug, w.timezone, w.owner_id, sp.code)::text
   from public.workspaces w join public.subscription_plans sp on sp.id = w.plan_id where w.slug = 'outsider-space'),
  row('Outsider Space', 'outsider-space', 'Asia/Kolkata', tests.id('outsider'), 'free')::text,
  'create_workspace: trims the name, lower-cases the slug, uses the free plan');
select is(
  (select wm.role from public.workspace_members wm join public.workspaces w on w.id = wm.workspace_id
   where w.slug = 'outsider-space' and wm.user_id = tests.id('outsider')),
  'owner', 'create_workspace: the creator becomes the owner member');
select is(
  (select p.default_workspace_id from public.profiles p where p.id = tests.id('outsider')),
  (select w.id from public.workspaces w where w.slug = 'outsider-space'),
  'create_workspace: sets the default workspace when there was none');
select is(tests.run_as('outsider', $$select 1 from public.workspaces$$), 'rows:1', 'create_workspace: the creator can read the new workspace');

-- ===========================================================================
-- accept_invitation
-- ===========================================================================
select tests.create_user('invitee-a');   -- email invitee-a@test.local matches the fixture invitation
select tests.create_user('invitee-b');

select is(tests.run_as_msg('anon', $$select public.accept_invitation('token-a')$$) like 'error:permission denied%',
  true, 'accept_invitation: anon cannot call it');
select is(tests.run_as_msg('invitee-a', $$select public.accept_invitation('wrong-token')$$),
  'error:NOT_FOUND:invitation_not_found', 'accept_invitation: unknown token');
select is(tests.run_as_msg('invitee-a', $$select public.accept_invitation('')$$),
  'error:NOT_FOUND:invitation_not_found', 'accept_invitation: empty token');
select is(tests.run_as_msg('outsider', $$select public.accept_invitation('token-a')$$),
  'error:NOT_FOUND:invitation_not_found', 'accept_invitation: a token sent to somebody else is not confirmed');

update public.workspace_invitations set expires_at = now() - interval '1 minute' where id = tests.id('b_invitation');
select is(tests.run_as_msg('invitee-b', $$select public.accept_invitation('token-b')$$),
  'error:CONFLICT:invitation_expired', 'accept_invitation: expired invitation');
update public.workspace_invitations set expires_at = now() + interval '1 day', status = 'revoked' where id = tests.id('b_invitation');
select is(tests.run_as_msg('invitee-b', $$select public.accept_invitation('token-b')$$),
  'error:CONFLICT:invitation_revoked', 'accept_invitation: revoked invitation');

select tests.authenticate_as('invitee-a');
select is(public.accept_invitation('token-a'), 'test-ws-a', 'accept_invitation: returns the workspace slug');
select tests.clear_authentication();

select is(
  (select row(wm.role, wm.status, wm.invited_by)::text from public.workspace_members wm
   where wm.workspace_id = tests.id('ws_a') and wm.user_id = tests.id('invitee-a')),
  row('editor', 'active', tests.id('a_owner'))::text,
  'accept_invitation: creates the membership with the invited role');
select is(
  (select row(wi.status, wi.accepted_at is not null)::text from public.workspace_invitations wi where wi.id = tests.id('a_invitation')),
  row('accepted', true)::text, 'accept_invitation: marks the invitation accepted');
select is(tests.run_as_msg('invitee-a', $$select public.accept_invitation('token-a')$$),
  'error:CONFLICT:invitation_accepted', 'accept_invitation: a token works once');
select is(tests.run_as('invitee-a', $$select 1 from public.posts where workspace_id = tests.id('ws_a')$$) <> 'rows:0',
  true, 'accept_invitation: the new member can read workspace data');

-- ===========================================================================
-- set_member_role
-- ===========================================================================
select is(tests.run_as_msg('anon', $$select public.set_member_role(tests.id('a_member_viewer'), 'editor')$$) like 'error:permission denied%',
  true, 'set_member_role: anon cannot call it');
select is(tests.run_as_msg(u, $$select public.set_member_role(tests.id('a_member_viewer'), 'editor')$$),
  expected, format('set_member_role: by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'),
             ('a_editor', 'error:FORBIDDEN:role_not_allowed'),
             ('a_contributor', 'error:FORBIDDEN:role_not_allowed'),
             ('a_viewer', 'error:FORBIDDEN:role_not_allowed')) t (u, expected);

select is(tests.run_as_msg('a_admin', $$select public.set_member_role(tests.id('a_member_viewer'), 'superuser')$$),
  'error:VALIDATION:role_unknown', 'set_member_role: unknown role');
select is(tests.run_as_msg('a_admin', $$select public.set_member_role(gen_random_uuid(), 'editor')$$),
  'error:NOT_FOUND:member_not_found', 'set_member_role: unknown member');
select is(tests.run_as_msg('a_admin', $$select public.set_member_role(tests.id('a_member_owner'), 'viewer')$$),
  'error:FORBIDDEN:owner_role_is_fixed', 'set_member_role: an admin cannot change the owner');
select is(tests.run_as_msg('a_owner', $$select public.set_member_role(tests.id('a_member_owner'), 'viewer')$$),
  'error:FORBIDDEN:owner_role_is_fixed', 'set_member_role: the owner cannot demote themself');
select is(tests.run_as_msg('a_admin', $$select public.set_member_role(tests.id('a_member_admin'), 'owner')$$),
  'error:FORBIDDEN:only_owner_transfers_ownership', 'set_member_role: an admin cannot take ownership');
select is(tests.run_as_msg('a_admin', $$select public.set_member_role(tests.id('a_member_editor'), 'owner')$$),
  'error:FORBIDDEN:only_owner_transfers_ownership', 'set_member_role: an admin cannot hand out ownership');

select is(tests.exec_as('a_admin', $$select public.set_member_role(tests.id('a_member_contributor'), 'editor')$$),
  'rows:1', 'set_member_role: an admin changes a role');
select is((select role from public.workspace_members where id = tests.id('a_member_contributor')), 'editor',
  'set_member_role: the role is stored');
select is(
  (select row(al.actor_id, al.actor_type, al.entity_id, al.metadata ->> 'before', al.metadata ->> 'after')::text
   from public.activity_logs al
   where al.workspace_id = tests.id('ws_a') and al.action = 'member.role_changed'),
  row(tests.id('a_admin'), 'user', tests.id('a_member_contributor'), 'contributor', 'editor')::text,
  'set_member_role: writes the audit log with before and after');
select is(tests.run_as('a_contributor', $$update public.posts set title = 't' where id = tests.id('a_post_editor')$$),
  'rows:1', 'set_member_role: the new role applies immediately (no JWT refresh needed)');

-- Ownership transfer
select is(tests.exec_as('a_owner', $$select public.set_member_role(tests.id('a_member_admin'), 'owner')$$),
  'rows:1', 'set_member_role: the owner transfers ownership');
select is(
  (select string_agg(wm.role, ',' order by wm.role) from public.workspace_members wm
   where wm.id in (tests.id('a_member_admin'), tests.id('a_member_owner'))),
  'admin,owner', 'ownership transfer: old owner is admin, new owner is owner');
select is((select role from public.workspace_members where id = tests.id('a_member_admin')), 'owner', 'ownership transfer: target is owner');
select is((select owner_id from public.workspaces where id = tests.id('ws_a')), tests.id('a_admin'),
  'ownership transfer: workspaces.owner_id follows');
select is(
  (select count(*) from public.workspace_members wm where wm.workspace_id = tests.id('ws_a') and wm.role = 'owner'),
  1::bigint, 'ownership transfer: still exactly one owner');
select is(
  (select count(*) from public.activity_logs al where al.workspace_id = tests.id('ws_a') and al.action = 'workspace.ownership_transferred'),
  1::bigint, 'ownership transfer: audited');

-- ===========================================================================
-- remove_member (a_admin is now the owner, a_owner an admin)
-- ===========================================================================
select is(tests.run_as_msg(u, $$select public.remove_member(tests.id('a_member_viewer'))$$),
  expected, format('remove_member: by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'),
             ('a_editor', 'error:FORBIDDEN:role_not_allowed'),
             ('a_viewer', 'error:FORBIDDEN:role_not_allowed')) t (u, expected);
select is(tests.run_as_msg('a_owner', $$select public.remove_member(tests.id('a_member_admin'))$$),
  'error:FORBIDDEN:owner_cannot_be_removed', 'remove_member: the owner cannot be removed');
select is(tests.run_as_msg('a_owner', $$select public.remove_member(gen_random_uuid())$$),
  'error:NOT_FOUND:member_not_found', 'remove_member: unknown member');
select is(tests.exec_as('a_owner', $$select public.remove_member(tests.id('a_member_viewer'))$$), 'rows:1', 'remove_member: happy path');
select is(tests.run_as('a_viewer', $$select 1 from public.workspaces$$), 'rows:0', 'remove_member: the removed user loses access');

-- ===========================================================================
-- get_workspace_members
-- ===========================================================================
select is(tests.run_as('b_viewer', $$select * from public.get_workspace_members(tests.id('ws_b'))$$), 'rows:5',
  'get_workspace_members: a member gets the team list');
select tests.authenticate_as('b_viewer');
select is(
  (select count(*) from public.get_workspace_members(tests.id('ws_b')) m where m.email is not null),
  0::bigint, 'get_workspace_members: a viewer gets no email addresses');
select is(
  (select m.full_name from public.get_workspace_members(tests.id('ws_b')) m where m.role = 'owner'),
  'B Owner', 'get_workspace_members: names are included');
select tests.clear_authentication();
select tests.authenticate_as('b_admin');
select is(
  (select m.email from public.get_workspace_members(tests.id('ws_b')) m where m.role = 'viewer'),
  'b_viewer@test.local', 'get_workspace_members: an admin gets email addresses');
select tests.clear_authentication();
select is(tests.run_as_msg('anon', $$select * from public.get_workspace_members(tests.id('ws_b'))$$) like 'error:permission denied%',
  true, 'get_workspace_members: anon cannot call it');

-- ===========================================================================
-- delete_workspace
-- ===========================================================================
select is(tests.run_as_msg(u, $$select public.delete_workspace(tests.id('ws_b'))$$),
  expected, format('delete_workspace: by %s -> %s', u, expected))
from (values ('b_admin', 'error:FORBIDDEN:owner_only'), ('b_editor', 'error:FORBIDDEN:owner_only'),
             ('b_viewer', 'error:FORBIDDEN:owner_only'), ('b_owner', 'rows:1')) t (u, expected);
select is(tests.exec_as('b_owner', $$select public.delete_workspace(tests.id('ws_b'))$$), 'rows:1', 'delete_workspace: happy path');
select isnt((select deleted_at from public.workspaces where id = tests.id('ws_b')), null, 'delete_workspace: soft delete (row kept)');
select is(tests.run_as('b_owner', $$select 1 from public.workspaces$$), 'rows:0', 'delete_workspace: the workspace disappears for its members');
select is(tests.run_as('b_owner', $$select 1 from public.posts$$), 'rows:0', 'delete_workspace: its data is closed at once');
select is(tests.run_as('b_editor', $$update public.posts set title = 'x' where workspace_id = tests.id('ws_b')$$), 'rows:0',
  'delete_workspace: nobody can write to it any more');

select * from finish();
rollback;
