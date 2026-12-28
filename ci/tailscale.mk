# SPDX-License-Identifier: GPL-2.0-only
# Replace only the pinned packages/net/tailscale Makefile in a disposable build.
# Reuse its config and procd integration, without downgrading the node.
include $(TOPDIR)/rules.mk

PKG_NAME:=tailscale
PKG_VERSION:=1.104.1
PKG_RELEASE:=1
PKG_SOURCE:=tailscale_$(PKG_VERSION)_arm64.tgz
PKG_SOURCE_URL:=https://pkgs.tailscale.com/stable
PKG_HASH:=f60294374967f3dfd8cf57bbbd474d6cfce32d123e3a8ddeab82a87940daa806
PKG_BUILD_DIR:=$(BUILD_DIR)/tailscale_$(PKG_VERSION)_arm64
PKG_LICENSE:=BSD-3-Clause
PKG_CPE_ID:=cpe:/a:tailscale:tailscale

include $(INCLUDE_DIR)/package.mk
# Both upstream binaries are static and already stripped.
RSTRIP:=:

define Package/tailscale
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=VPN
  TITLE:=Tailscale (official arm64 distribution)
  URL:=https://tailscale.com
  DEPENDS:=@aarch64 +ca-bundle +kmod-tun
  PROVIDES:=tailscaled
endef

define Package/tailscale/conffiles
/etc/config/tailscale
/etc/tailscale/
endef

define Build/Compile
endef

define Package/tailscale/install
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/etc/init.d $(1)/etc/config $(1)/etc/tailscale
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/tailscale $(1)/usr/sbin/tailscale
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/tailscaled $(1)/usr/sbin/tailscaled
	$(INSTALL_BIN) ./files/tailscale.init $(1)/etc/init.d/tailscale
	$(INSTALL_CONF) ./files/tailscale.conf $(1)/etc/config/tailscale
endef

$(eval $(call BuildPackage,tailscale))
