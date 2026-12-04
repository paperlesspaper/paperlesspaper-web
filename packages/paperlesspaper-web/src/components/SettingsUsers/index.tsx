import React from "react";
import { UserNameNew } from "components/UserName";
import Avatar from "components/Avatar";
import useSettingsOverview from "helpers/useSettingsOverviewNew";
import { Trans } from "react-i18next";
import SettingsSidebar from "components/Settings/SettingsWithSidebar";
import { Item, Tag } from "@progressiveui/react";
import SettingsUsersDetail from "./SettingsUsersDetail";
import styles from "./styles.module.scss";

import useCurrentUser from "helpers/useCurrentUser";
import UserMeta from "components/UserMeta";
import { usersApi } from "ducks/usersApi";

export default function SettingsUser() {
  const settingsOverview = useSettingsOverview({
    name: "users",
    api: usersApi,
  });

  const currentUser = useCurrentUser();

  return (
    <SettingsSidebar
      settingsOverview={settingsOverview}
      contentNewText={<Trans>Invite</Trans>}
      details={<SettingsUsersDetail />}
      sortData={(data) => {
        return [
          ...data.filter(({ id }) => id === currentUser?.data?.id),
          ...data.filter(({ id }) => id !== currentUser?.data?.id),
        ];
      }}
      item={({ e, ...other }) => {
        const statusBadge = currentUser?.data?.id === e.id ? (
          <Tag type="success" className={styles.thisYou}>
            <Trans>This is you</Trans>
          </Tag>
        ) : e.status === "invited" ? (
          <Tag type="info">
            <Trans>Pending Invitation</Trans>
          </Tag>
        ) : null;
        const limitedAccess = e.role === "onlyself";
        const hasAddress = e.meta?.street || e.meta?.postal || e.meta?.city;

        return (
          <Item
            {...other}
            className={styles.userRow}
            title={<UserNameNew user={e} />}
            image={<Avatar kind="medium" user={e} className={styles.avatar} />}
            subContent={e.meta?.phone}
            hint={(statusBadge || limitedAccess) && (
              <>
                {statusBadge}
                {limitedAccess && (
                  <Tag type="info">
                    <Trans>Limited Access</Trans>
                  </Tag>
                )}
              </>
            )}
          >
            {hasAddress && <UserMeta user={e} />}
          </Item>
        );
      }}
    ></SettingsSidebar>
  );
}
