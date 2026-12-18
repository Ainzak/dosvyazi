using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace App.Api.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class CommunityNotificationDefaults : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "CK_ConversationPreference_Kind",
                table: "ConversationPreferences");

            migrationBuilder.CreateIndex(
                name: "IX_ConversationPreferences_Kind_ContainerId_Mode",
                table: "ConversationPreferences",
                columns: new[] { "Kind", "ContainerId", "Mode" });

            migrationBuilder.AddCheckConstraint(
                name: "CK_ConversationPreference_Kind",
                table: "ConversationPreferences",
                sql: "\"Kind\" IN ('channel','direct','default')");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_ConversationPreferences_Kind_ContainerId_Mode",
                table: "ConversationPreferences");

            migrationBuilder.DropCheckConstraint(
                name: "CK_ConversationPreference_Kind",
                table: "ConversationPreferences");

            migrationBuilder.AddCheckConstraint(
                name: "CK_ConversationPreference_Kind",
                table: "ConversationPreferences",
                sql: "\"Kind\" IN ('channel','direct')");
        }
    }
}
