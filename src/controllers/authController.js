module.exports = {
  async getMe(req, res) {
    const { user } = req.auth;
    res.status(200).json({
      success: true,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        isBlocked: user.isBlocked,
        roleSelected: user.roleSelected,
        phone: user.phone || '',
        bio: user.bio || '',
        location: user.location || '',
        avatarUrl: user.avatarUrl || user.image || '',
        businessName: user.businessName,
        subscriptionPlan: user.subscriptionPlan,
        subscriptionExpiresAt: user.subscriptionExpiresAt,
      },
    });
  },
};
