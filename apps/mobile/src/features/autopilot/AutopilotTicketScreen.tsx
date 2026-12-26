import { latestMacBuild } from "@t3tools/client-runtime/autopilot/viewModel";
import type { AutopilotSnapshot, AutopilotTicket } from "@t3tools/contracts/autopilot";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { T, useGT, Var } from "gt-react-native";
import { type ReactNode, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { cn } from "../../lib/cn";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { autopilotEnvironment, useAutopilotEnvironment } from "../../state/autopilot";
import {
  Card,
  PhaseLabel,
  SessionStateLabel,
  ticketLabel,
  useAutopilotCommand,
  useAutopilotDateTime,
} from "./autopilotShared";

export type AutopilotTicketParams = { readonly fb: number };

/** The server refuses a longer comment. */
const COMMENT_MAX_LENGTH = 4000;

const PHASE_TONE: Record<string, { readonly chip: string; readonly text: string }> = {
  held: { chip: "bg-warning", text: "text-warning-foreground" },
  working: { chip: "bg-primary/15", text: "text-primary-text" },
};
const OTHER_PHASE_TONE = { chip: "bg-subtle-strong", text: "text-foreground-secondary" };

function FactRow(props: { readonly label: ReactNode; readonly children: ReactNode }) {
  return (
    <View className="min-h-[44px] flex-row items-center gap-3 border-b border-separator px-4 py-2.5">
      <Text className="w-24 text-sm text-foreground-muted">{props.label}</Text>
      <View className="min-w-0 flex-1 items-end">{props.children}</View>
    </View>
  );
}

function TicketBody(props: {
  readonly snapshot: AutopilotSnapshot;
  readonly ticket: AutopilotTicket;
  readonly canAct: boolean;
  readonly environmentId: Parameters<typeof useAutopilotCommand>[1];
}) {
  const { snapshot, ticket, canAct } = props;
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const formatTime = useAutopilotDateTime();
  const postComment = useAutopilotCommand(autopilotEnvironment.postComment, props.environmentId);
  const launchBuild = useAutopilotCommand(autopilotEnvironment.launchBuild, props.environmentId);
  const releaseLane = useAutopilotCommand(autopilotEnvironment.releaseLane, props.environmentId);
  const [sheet, setSheet] = useState<"works" | "reply" | null>(null);
  const [reply, setReply] = useState("");

  const label = ticketLabel(ticket.fb);
  const lane = snapshot.lanes.find((candidate) => candidate.ticketFb === ticket.fb) ?? null;
  const session = lane?.sessions.find((candidate) => candidate.active) ?? lane?.sessions[0] ?? null;
  const build = latestMacBuild(snapshot, ticket.fb);
  const buildTime = build === null ? null : formatTime(build.createdAt);
  const worksKey = `works:${ticket.fb}`;
  const replyKey = `reply:${ticket.fb}`;
  const replyText = reply.trim();
  const phaseTone = PHASE_TONE[ticket.phase] ?? OTHER_PHASE_TONE;

  // Releasing ends the lane's agent sessions mid-run, so it asks first.
  const confirmReleaseLane = (worker: string) =>
    Dialog.confirm({
      title: gt`Release lane ${{ worker }}?`,
      message: gt`This stops the lane's agent sessions and unassigns its ticket, so the autopilot can start new work there.`,
      confirmText: gt({ context: "verb, frees an autopilot lane" })`Release`,
      destructive: true,
      onConfirm: () => void releaseLane.start(worker, { worker }),
    });

  const markWorks = async () => {
    if (await postComment.start(worksKey, { fb: ticket.fb, body: "works" })) setSheet(null);
  };
  const sendReply = async () => {
    if (replyText.length === 0) return;
    if (await postComment.start(replyKey, { fb: ticket.fb, body: replyText })) {
      setReply("");
      setSheet(null);
    }
  };

  return (
    <>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 px-5 pt-3"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        <View className="gap-2">
          <View className={cn("self-start rounded-full px-2.5 py-1", phaseTone.chip)}>
            <Text className={cn("font-t3-medium text-xs", phaseTone.text)}>
              <PhaseLabel phase={ticket.phase} />
            </Text>
          </View>
          <Text selectable className="font-t3-bold text-xl text-foreground">
            {ticket.title}
          </Text>
          {lane === null ? null : (
            <Text className="font-mono text-xs text-foreground-muted" numberOfLines={1}>
              {lane.branch === ""
                ? gt`Lane ${{ lane: lane.worker }}`
                : gt`Lane ${{ lane: lane.worker }} · ${{ branch: lane.branch }}`}
            </Text>
          )}
        </View>

        <Card>
          <FactRow label={<T>Pull request</T>}>
            {ticket.prNumber === null ? (
              <Text className="text-sm text-foreground-muted">
                <T>No PR yet</T>
              </Text>
            ) : ticket.prUrl === null ? (
              <Text className="text-sm text-foreground">#{ticket.prNumber}</Text>
            ) : (
              <Pressable
                accessibilityRole="link"
                accessibilityLabel={gt`Pull request ${{ number: ticket.prNumber }}`}
                hitSlop={12}
                onPress={() => {
                  if (ticket.prUrl !== null) void tryOpenExternalUrl(ticket.prUrl, "external-link");
                }}
                className="active:opacity-60"
              >
                <Text className="text-sm text-primary-text">#{ticket.prNumber}</Text>
              </Pressable>
            )}
          </FactRow>
          <FactRow label={<T context="code review status of a ticket">Review</T>}>
            <Text className="text-sm text-foreground" numberOfLines={2}>
              {ticket.reviewVerdict ?? gt`No review yet`}
            </Text>
          </FactRow>
          <FactRow label={<T>Build</T>}>
            <Text className="text-sm text-foreground">
              {build === null ? (
                gt`No build yet`
              ) : (
                <T>
                  Mac · <Var>{buildTime}</Var>
                </T>
              )}
            </Text>
          </FactRow>
          <FactRow label={<T context="agent session">Session</T>}>
            <Text
              className={cn(
                "text-sm",
                session?.state === "blocked" ? "text-primary-text" : "text-foreground",
              )}
            >
              {session === null ? gt`No session` : <SessionStateLabel state={session.state} />}
            </Text>
          </FactRow>
        </Card>

        {ticket.needsYou === null ? null : (
          <View className="gap-1.5 rounded-2xl border border-warning-border bg-warning p-4">
            <Text className="font-t3-medium text-xs text-warning-foreground">
              <T>The autopilot is asking</T>
            </Text>
            <Text selectable className="text-sm text-foreground">
              {ticket.needsYou}
            </Text>
          </View>
        )}

        <View className="gap-3">
          <Button
            label={gt`Launch build on Mac Studio`}
            icon="play"
            tone="primary"
            fullWidth
            disabled={!canAct || build === null}
            loading={build !== null && launchBuild.isPending(build.id)}
            onPress={() => {
              if (build !== null) void launchBuild.start(build.id, { buildId: build.id });
            }}
          />
          <View className="flex-row gap-3">
            {ticket.phase === "held" ? (
              <View className="flex-1">
                <Button
                  label={gt`Works, land it`}
                  fullWidth
                  disabled={!canAct || postComment.isPending(worksKey)}
                  onPress={() => setSheet("works")}
                />
              </View>
            ) : null}
            <View className="flex-1">
              <Button
                label={gt`Reply on ticket`}
                fullWidth
                disabled={!canAct}
                onPress={() => setSheet("reply")}
              />
            </View>
          </View>
          {ticket.phase === "held" && lane !== null ? (
            <Button
              label={gt`Release lane ${{ worker: lane.worker }}`}
              tone="danger"
              fullWidth
              disabled={!canAct || releaseLane.isPending(lane.worker)}
              loading={releaseLane.isPending(lane.worker)}
              onPress={() => confirmReleaseLane(lane.worker)}
            />
          ) : null}
          {ticket.notionUrl === null ? null : (
            <Button
              label={gt({ context: "verb, opens the ticket in Notion" })`Open ticket`}
              icon="safari"
              tone="text"
              fullWidth
              onPress={() => {
                if (ticket.notionUrl !== null)
                  void tryOpenExternalUrl(ticket.notionUrl, "external-link");
              }}
            />
          )}
        </View>
      </ScreenScrollView>

      {sheet === "works" ? (
        <Sheet
          title={gt`Land ${{ ticket: label }}?`}
          onClose={() => setSheet(null)}
          dismissDisabled={postComment.isPending(worksKey)}
        >
          <ScreenScrollView
            contentInsetAdjustmentBehavior="automatic"
            contentContainerClassName="gap-4 p-5"
            contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
          >
            <Text className="text-sm leading-5 text-foreground-muted">
              {ticket.prNumber === null
                ? gt`This posts "works" on ${{ ticket: label }}, and the autopilot lands it.`
                : gt`This posts "works" on ${{ ticket: label }}, and the autopilot lands PR #${{ number: ticket.prNumber }}.`}
            </Text>
            <Button
              label={gt`Land it`}
              tone="primary"
              fullWidth
              disabled={!canAct}
              loading={postComment.isPending(worksKey)}
              onPress={() => void markWorks()}
            />
            <Button
              label={gt`Cancel`}
              fullWidth
              disabled={postComment.isPending(worksKey)}
              onPress={() => setSheet(null)}
            />
          </ScreenScrollView>
        </Sheet>
      ) : null}

      {sheet === "reply" ? (
        <Sheet
          title={gt`Reply on ${{ ticket: label }}`}
          onClose={() => setSheet(null)}
          dismissDisabled={postComment.isPending(replyKey)}
        >
          <ScreenScrollView
            contentInsetAdjustmentBehavior="automatic"
            keyboardShouldPersistTaps="handled"
            contentContainerClassName="gap-4 p-5"
            contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
          >
            <TextInput
              accessibilityLabel={gt`Reply`}
              placeholder={gt`Write a comment for the ticket`}
              value={reply}
              onChangeText={setReply}
              multiline
              autoFocus
              maxLength={COMMENT_MAX_LENGTH}
              editable={!postComment.isPending(replyKey)}
              className="min-h-28 rounded-2xl bg-grouped-card p-4 text-base text-foreground"
              textAlignVertical="top"
            />
            <Button
              label={gt({ context: "verb, posts the reply" })`Send`}
              tone="primary"
              fullWidth
              disabled={!canAct || replyText.length === 0}
              loading={postComment.isPending(replyKey)}
              onPress={() => void sendReply()}
            />
          </ScreenScrollView>
        </Sheet>
      ) : null}
    </>
  );
}

/** One autopilot ticket: where it stands, its PR, build and session, and what to do next. */
export function AutopilotTicketScreen({ route }: StaticScreenProps<AutopilotTicketParams>) {
  const gt = useGT();
  const navigation = useNavigation();
  const { environmentId, snapshot, canAct } = useAutopilotEnvironment();
  const fb = Number(route.params.fb);
  const ticket = snapshot?.tickets.find((candidate) => candidate.fb === fb) ?? null;
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={ticketLabel(fb)}
        onBack={() => {
          if (navigation.canGoBack()) navigation.goBack();
        }}
      />
      {snapshot === null || snapshot.availability !== "available" ? (
        <EmptyState
          variant="plain"
          title={gt`The autopilot is not available`}
          detail={gt`None of your connected environments runs ${{ cli: "storyforge-autopilot" }}.`}
        />
      ) : ticket === null ? (
        <EmptyState
          variant="plain"
          title={gt`This ticket is not in the autopilot's list`}
          detail={gt`It may have landed or been closed.`}
        />
      ) : (
        <TicketBody
          key={ticket.fb}
          snapshot={snapshot}
          ticket={ticket}
          canAct={canAct}
          environmentId={environmentId}
        />
      )}
    </View>
  );
}
