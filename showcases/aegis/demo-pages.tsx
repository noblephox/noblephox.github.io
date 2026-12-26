"use client"

import { type ReactNode, Suspense, useEffect, useState } from "react"
import { notFound, useSearchParams } from "next/navigation"

import { AuditScreen } from "@/app/(panel)/_components/audit-screen"
import { GroupsScreen } from "@/app/(panel)/_components/groups-screen"
import { OverviewScreen } from "@/app/(panel)/_components/overview-screen"
import { ProjectFormScreen } from "@/app/(panel)/_components/project-form-screen"
import { ProjectsScreen } from "@/app/(panel)/_components/projects-screen"
import { SettingsScreen } from "@/app/(panel)/_components/settings-screen"
import { UserDetailScreen } from "@/app/(panel)/_components/user-detail-screen"
import { UsersScreen } from "@/app/(panel)/_components/users-screen"
import { SetCrumb } from "@/components/kit/crumbs"
import { PageSkeleton } from "@/components/kit/states"
import { aegisApi, type StatusResponse } from "@/lib/aegis-api"
import { ApiError } from "@/lib/api"
import { ADDED_USER_PAGE, onReadAgain } from "@/lib/demo-data"
import { parseGroupList, type OperatorContext } from "@/lib/lockout"

/* The panel's pages, reading in the browser. */

type Read<T> = { data: T } | { error: unknown } | null

function Loaded<T>({
  load,
  children,
}: {
  load: () => Promise<T>
  children: (data: T) => ReactNode
}) {
  const [read, setRead] = useState<Read<T>>(null)
  useEffect(() => {
    let gone = false
    const run = () =>
      load().then(
        (data) => gone || setRead({ data }),
        (error: unknown) => gone || setRead({ error })
      )
    void run()
    const stop = onReadAgain(() => void run())
    return () => {
      gone = true
      stop()
    }
    // What a page loads depends on its address alone, and another address is another page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (!read) return <PageSkeleton />
  if ("data" in read) return children(read.data)
  if (read.error instanceof ApiError && read.error.status === 404) notFound()
  throw read.error
}

/** As `getOperatorContext` on the server: who the self-lockout checks look after. */
async function operatorOf(status: StatusResponse): Promise<OperatorContext | null> {
  const user = await aegisApi.userGet(status.actor).then(
    (res) => res.user,
    () => null
  )
  return (
    user && {
      username: user.username,
      groups: user.groups,
      method: "mtls",
      panelDomain: status.panel_domain,
      panelGroups: parseGroupList(status.panel_group),
    }
  )
}

async function readStatus() {
  const status = await aegisApi.status()
  return { status, operator: await operatorOf(status) }
}

export function OverviewDemo() {
  return (
    <Loaded
      load={() =>
        Promise.all([readStatus(), aegisApi.usersList(), aegisApi.projectsList()])
      }
    >
      {([{ status, operator }, { users }, { managed }]) => (
        <OverviewScreen
          initial={status}
          initialUsers={users}
          initialProjects={managed}
          operator={operator}
        />
      )}
    </Loaded>
  )
}

export function ProjectsDemo() {
  return (
    <Loaded load={() => aegisApi.projectsList()}>
      {({ managed, external }) => (
        <ProjectsScreen initialManaged={managed} initialExternal={external} />
      )}
    </Loaded>
  )
}

function ProjectForm({ id }: { id?: string }) {
  return (
    <Loaded
      load={() =>
        Promise.all([
          readStatus(),
          aegisApi.groupsList(),
          id === undefined ? undefined : aegisApi.projectGet(id),
        ])
      }
    >
      {([{ status, operator }, { groups }, found]) => (
        <ProjectFormScreen
          serverDomain={status.domain}
          panelDomain={status.panel_domain}
          ssoEnabled={status.sso.enabled}
          availableGroups={groups}
          operator={operator}
          initial={found?.project}
        />
      )}
    </Loaded>
  )
}

export const NewProjectDemo = () => <ProjectForm />
export const ProjectDemo = ({ id }: { id: string }) => <ProjectForm key={id} id={id} />

export function UsersDemo() {
  return (
    <Loaded
      load={() =>
        Promise.all([aegisApi.usersList(), aegisApi.groupsList(), aegisApi.caList()])
      }
    >
      {([{ users }, { groups }, { ca_keys }]) => (
        <UsersScreen initial={users} availableGroups={groups} initialCAKeys={ca_keys} />
      )}
    </Loaded>
  )
}

function UserPage({ username }: { username: string }) {
  return (
    <Loaded
      load={() =>
        Promise.all([
          aegisApi.userGet(username),
          aegisApi.groupsList(),
          aegisApi.caList(),
          readStatus(),
        ])
      }
    >
      {([{ user, sessions }, { groups }, { ca_keys }, { operator }]) => (
        <UserDetailScreen
          initialUser={user}
          initialSessions={sessions}
          availableGroups={groups}
          caKeys={ca_keys}
          operator={operator}
        />
      )}
    </Loaded>
  )
}

function AddedUser() {
  const name = useSearchParams().get("name") ?? ""
  return (
    <>
      <SetCrumb segment={ADDED_USER_PAGE} label={name} />
      <UserPage key={name} username={name} />
    </>
  )
}

export function UserDemo({ username }: { username: string }) {
  if (username !== ADDED_USER_PAGE) return <UserPage key={username} username={username} />
  return (
    <Suspense fallback={<PageSkeleton />}>
      <AddedUser />
    </Suspense>
  )
}

export function GroupsDemo() {
  return (
    <Loaded load={() => Promise.all([aegisApi.groupsList(), readStatus()])}>
      {([{ groups }, { operator }]) => (
        <GroupsScreen initial={groups} operator={operator} />
      )}
    </Loaded>
  )
}

export function AuditDemo() {
  return (
    <Loaded
      load={() =>
        Promise.all([
          aegisApi.auditList({ limit: 200 }),
          aegisApi.logsEvents({ limit: 200 }),
        ])
      }
    >
      {([{ entries }, { events }]) => (
        <AuditScreen initialAudit={entries} initialEvents={events} />
      )}
    </Loaded>
  )
}

export function SettingsDemo() {
  return (
    <Loaded load={() => Promise.all([aegisApi.status(), aegisApi.logsPolicyGet()])}>
      {([status, logs]) => (
        <SettingsScreen
          domain={status.domain}
          method="mtls"
          initialSSO={status.sso}
          initialLogs={logs}
        />
      )}
    </Loaded>
  )
}
