package files

import (
	"fmt"
	"strconv"
)

// On-disk layout shared by the local store, the database and the synchronizer.
//
// The visible part of every storage policy is a mirror of the logical tree:
//
//	files/users/<user-id>/<node path>   personal spaces
//	files/groups/<group-id>/<node path> group spaces
//	system/avatars/<user-id>/avatar.<ext>
//	system/logo/logo.<ext>
//
// Internal staging data lives below .carp (never shown by the synchronizer).
const (
	FilesPrefix  = "files"
	UsersPrefix  = FilesPrefix + "/users"
	GroupsPrefix = FilesPrefix + "/groups"
	TrashPrefix  = ".carp/trash/users"
	SystemPrefix = "system"
	AvatarPrefix = SystemPrefix + "/avatars"
	LogoPrefix   = SystemPrefix + "/logo"
	TempDir      = ".carp/tmp"
)

// DiskRoot is the physical directory (relative to a storage policy root) of a
// personal or group space.
func DiskRoot(ownerID int64, groupID *int64) string {
	if groupID != nil {
		return GroupsPrefix + "/" + strconv.FormatInt(*groupID, 10)
	}
	return UsersPrefix + "/" + strconv.FormatInt(ownerID, 10)
}

// DiskPath maps a logical node path to its mirrored file path.
func DiskPath(ownerID int64, groupID *int64, logicalPath string) string {
	root := DiskRoot(ownerID, groupID)
	if logicalPath == "" {
		return root
	}
	return root + "/" + logicalPath
}

// TrashDiskRoot is the internal directory holding one top-level trash entry.
// The item's original logical path (including its name) is appended to it.
func TrashDiskRoot(ownerID, topID int64) string {
	return TrashPrefix + "/" + strconv.FormatInt(ownerID, 10) + "/" + strconv.FormatInt(topID, 10)
}

// TrashDiskPath maps a node in a trashed subtree to its quarantine path.
func TrashDiskPath(ownerID, topID int64, logicalPath string) string {
	return TrashDiskRoot(ownerID, topID) + "/" + logicalPath
}

// AvatarDiskPath is the visible path of a user's avatar. ext includes the dot.
func AvatarDiskPath(userID int64, ext string) string {
	return AvatarPrefix + "/" + strconv.FormatInt(userID, 10) + "/avatar" + ext
}

// LogoDiskPath is the visible path of the site logo. ext includes the dot.
func LogoDiskPath(ext string) string {
	return LogoPrefix + "/logo" + ext
}

// SafeExt returns a lower-case extension including the dot. The caller decides
// which extensions are allowed for its asset kind.
func SafeExt(name string) string {
	for i := len(name) - 1; i >= 0; i-- {
		if name[i] == '.' {
			if i == 0 {
				return ""
			}
			return lowerASCII(name[i:])
		}
	}
	return ""
}

func lowerASCII(s string) string {
	b := []byte(s)
	for i := range b {
		if b[i] >= 'A' && b[i] <= 'Z' {
			b[i] += 'a' - 'A'
		}
	}
	return string(b)
}

// LayoutLabel is a small helper for error messages and diagnostics.
func LayoutLabel(ownerID int64, groupID *int64, logicalPath string) string {
	return fmt.Sprintf("%s", DiskPath(ownerID, groupID, logicalPath))
}
